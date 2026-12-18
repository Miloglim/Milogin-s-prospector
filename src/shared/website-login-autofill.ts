import { websiteById } from './websites';

/** Sites whose login form may be filled from the local credential vault. */
export const LOGIN_AUTOFILL_SITE_IDS: readonly string[] = ['waimao'];

export function isLoginAutofillSite(siteId: string): boolean {
  return LOGIN_AUTOFILL_SITE_IDS.includes(siteId);
}

export interface WebsiteLoginCredentialStatus {
  siteId: string;
  saved: boolean;
  host?: string;
  username?: string;
  updatedAt?: string;
}

export interface WebsiteLoginCapture {
  host: string;
  username: string;
  password: string;
}

export interface WebsiteLoginFillOutcome {
  filled: boolean;
  reason?: 'no-password-field' | 'already-filled' | 'no-username-field' | 'error';
}

const TRAILING_DOT = /\.$/;

/** Host must belong to the catalog site (exact or subdomain) before credentials are read or saved. */
export function isLoginAllowedHost(siteId: string, host: string): boolean {
  const site = websiteById(siteId);
  if (!site) return false;
  const normalized = String(host ?? '').trim().toLowerCase().replace(TRAILING_DOT, '');
  if (!normalized) return false;
  try {
    const expected = new URL(site.url).hostname.toLowerCase();
    return normalized === expected || normalized.endsWith(`.${expected}`);
  } catch {
    // A malformed catalog URL fails closed.
    return false;
  }
}

/** Page-side helpers shared by capture and fill. Plain ES5 because it runs in a third-party page. */
const LOGIN_PAGE_HELPERS = String.raw`
  function isVisible(input) {
    if (!input || input.disabled || input.readOnly) return false;
    var style = window.getComputedStyle(input);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    var rect = input.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function textInputs(scope) {
    var all = scope.querySelectorAll('input');
    var result = [];
    for (var index = 0; index < all.length; index += 1) {
      var input = all[index];
      var type = (input.getAttribute('type') || 'text').toLowerCase();
      if (type === 'password' || type === 'hidden' || type === 'submit' || type === 'button'
        || type === 'checkbox' || type === 'radio' || type === 'file' || type === 'image') continue;
      if (isVisible(input)) result.push(input);
    }
    return result;
  }

  function findUsernameField(password) {
    var scope = password.form || password.closest('form') || document;
    var inputs = textInputs(scope);
    var before = [];
    var all = scope.querySelectorAll('input');
    var passwordIndex = Array.prototype.indexOf.call(all, password);
    for (var index = 0; index < inputs.length; index += 1) {
      var position = Array.prototype.indexOf.call(all, inputs[index]);
      if (passwordIndex < 0 || position < passwordIndex) before.push(inputs[index]);
    }
    var pool = before.length ? before : inputs;
    var index;
    for (index = 0; index < pool.length; index += 1) {
      var autocomplete = (pool[index].getAttribute('autocomplete') || '').toLowerCase();
      if (autocomplete === 'username' || autocomplete === 'email') return pool[index];
    }
    for (index = 0; index < pool.length; index += 1) {
      if ((pool[index].getAttribute('type') || '').toLowerCase() === 'email') return pool[index];
    }
    for (index = pool.length - 1; index >= 0; index -= 1) {
      var name = ((pool[index].getAttribute('name') || '') + ' ' + (pool[index].getAttribute('id') || '')).toLowerCase();
      if (name.indexOf('user') !== -1 || name.indexOf('account') !== -1 || name.indexOf('email') !== -1
        || name.indexOf('mail') !== -1 || name.indexOf('login') !== -1) return pool[index];
    }
    return pool[pool.length - 1] || null;
  }

  function findPasswordFields() {
    var all = document.querySelectorAll('input[type="password"]');
    var result = [];
    for (var index = 0; index < all.length; index += 1) {
      if (isVisible(all[index])) result.push(all[index]);
    }
    return result;
  }

  function setValue(input, value) {
    var descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value');
    if (descriptor && descriptor.set) descriptor.set.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
`;

/** Reads the values the user just typed. Main process keeps them in memory only. */
export const WEBSITE_LOGIN_CAPTURE_SCRIPT = String.raw`(function () {
  'use strict';

${LOGIN_PAGE_HELPERS}

  try {
    var passwords = findPasswordFields();
    var password = null;
    for (var index = 0; index < passwords.length; index += 1) {
      if (passwords[index].value) { password = passwords[index]; break; }
    }
    if (!password) return { ok: false, reason: 'no-password' };
    var username = findUsernameField(password);
    if (!username || !username.value) return { ok: false, reason: 'no-username' };
    return {
      ok: true,
      host: location.hostname,
      username: String(username.value).trim(),
      password: String(password.value)
    };
  } catch (error) {
    return { ok: false, reason: 'error' };
  }
})();`;

export interface WebsiteLoginFillValues {
  username: string;
  password: string;
}

/**
 * Builds the fixed fill script. Values are JSON-encoded so they cannot become code;
 * the page is never submitted and existing typing is never overwritten.
 */
export function buildWebsiteLoginFillScript(values: WebsiteLoginFillValues): string {
  const username = JSON.stringify(String(values.username ?? ''));
  const password = JSON.stringify(String(values.password ?? ''));
  return String.raw`(function (username, password) {
  'use strict';

${LOGIN_PAGE_HELPERS}

  try {
    var passwords = findPasswordFields();
    if (!passwords.length) return { filled: false, reason: 'no-password-field' };
    var target = null;
    for (var index = 0; index < passwords.length; index += 1) {
      if (!passwords[index].value) { target = passwords[index]; break; }
    }
    if (!target) return { filled: false, reason: 'already-filled' };
    var usernameField = findUsernameField(target);
    if (!usernameField) return { filled: false, reason: 'no-username-field' };
    if (!usernameField.value) setValue(usernameField, username);
    setValue(target, password);
    return { filled: true };
  } catch (error) {
    return { filled: false, reason: 'error' };
  }
})(${username}, ${password});`;
}

export function parseWebsiteLoginCapture(value: unknown): WebsiteLoginCapture | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.ok !== true) return null;
  const host = typeof candidate.host === 'string' ? candidate.host.trim() : '';
  const username = typeof candidate.username === 'string' ? candidate.username.trim() : '';
  const password = typeof candidate.password === 'string' ? candidate.password : '';
  if (!host || !username || !password) return null;
  return { host, username, password };
}

export function parseWebsiteLoginFillOutcome(value: unknown): WebsiteLoginFillOutcome {
  if (!value || typeof value !== 'object') return { filled: false, reason: 'error' };
  const candidate = value as Record<string, unknown>;
  if (candidate.filled === true) return { filled: true };
  const reason = typeof candidate.reason === 'string' ? candidate.reason : 'error';
  if (reason === 'no-password-field' || reason === 'already-filled' || reason === 'no-username-field') {
    return { filled: false, reason };
  }
  return { filled: false, reason: 'error' };
}
