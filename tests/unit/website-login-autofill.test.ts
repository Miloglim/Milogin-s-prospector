// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildWebsiteLoginFillScript,
  isLoginAllowedHost,
  isLoginAutofillSite,
  parseWebsiteLoginCapture,
  parseWebsiteLoginFillOutcome,
  WEBSITE_LOGIN_CAPTURE_SCRIPT,
} from '../../src/shared/website-login-autofill';

function loginForm(): void {
  document.body.innerHTML = `
    <form>
      <input id="account" type="text" name="account" />
      <input id="secret" type="password" name="password" />
      <button type="submit">登录</button>
    </form>`;
}

describe('website login host policy', () => {
  it('only registers explicit sites and their own hosts', () => {
    expect(isLoginAutofillSite('waimao')).toBe(true);
    expect(isLoginAutofillSite('linkedin')).toBe(false);
    expect(isLoginAllowedHost('waimao', 'waimao.office.163.com')).toBe(true);
    expect(isLoginAllowedHost('waimao', 'login.waimao.office.163.com')).toBe(true);
    expect(isLoginAllowedHost('waimao', 'waimao.office.163.com.evil.example')).toBe(false);
    expect(isLoginAllowedHost('waimao', 'evil.example')).toBe(false);
    expect(isLoginAllowedHost('unknown-site', 'waimao.office.163.com')).toBe(false);
  });
});

describe('website login page scripts', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    // JSDOM has no layout; every real input would otherwise look zero-sized and hidden.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 120, bottom: 24, width: 120, height: 24,
      toJSON: () => ({}),
    } as DOMRect);
  });

  it('fills empty account and password fields without submitting', () => {
    loginForm();
    const form = document.querySelector('form')!;
    let submitted = false;
    form.addEventListener('submit', () => { submitted = true; });

    const outcome = window.eval(buildWebsiteLoginFillScript({
      username: 'sales@example.com',
      password: 'p"w\\n123',
    }));

    expect(outcome).toEqual({ filled: true });
    expect((document.querySelector('#account') as HTMLInputElement).value).toBe('sales@example.com');
    expect((document.querySelector('#secret') as HTMLInputElement).value).toBe('p"w\\n123');
    expect(submitted).toBe(false);
  });

  it('never overwrites a password the user already typed', () => {
    loginForm();
    (document.querySelector('#secret') as HTMLInputElement).value = 'typed-here';
    const outcome = window.eval(buildWebsiteLoginFillScript({ username: 'sales@example.com', password: 'saved' }));
    expect(parseWebsiteLoginFillOutcome(outcome)).toEqual({ filled: false, reason: 'already-filled' });
    expect((document.querySelector('#secret') as HTMLInputElement).value).toBe('typed-here');
  });

  it('reports when the page has no password field', () => {
    document.body.innerHTML = '<div>首页</div>';
    const outcome = window.eval(buildWebsiteLoginFillScript({ username: 'sales@example.com', password: 'saved' }));
    expect(parseWebsiteLoginFillOutcome(outcome)).toEqual({ filled: false, reason: 'no-password-field' });
  });

  it('captures what the user typed for explicit save', () => {
    loginForm();
    (document.querySelector('#account') as HTMLInputElement).value = ' sales@example.com ';
    (document.querySelector('#secret') as HTMLInputElement).value = 'secret-value';
    const captured = parseWebsiteLoginCapture(window.eval(WEBSITE_LOGIN_CAPTURE_SCRIPT));
    expect(captured).toEqual({
      host: window.location.hostname,
      username: 'sales@example.com',
      password: 'secret-value',
    });
  });

  it('does not capture an empty form', () => {
    loginForm();
    expect(parseWebsiteLoginCapture(window.eval(WEBSITE_LOGIN_CAPTURE_SCRIPT))).toBeNull();
  });
});
