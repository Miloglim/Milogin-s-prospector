import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  session: {},
  WebContentsView: class {},
}));

import { isBrowserPermissionAllowed } from '../../src/main/adapters/website-browser.adapter';

describe('website browser permissions', () => {
  it('allows notifications from WhatsApp Web', () => {
    expect(isBrowserPermissionAllowed('notifications', 'https://web.whatsapp.com/')).toBe(true);
    expect(isBrowserPermissionAllowed('notifications', 'https://chat.whatsapp.com/')).toBe(true);
  });

  it('rejects notifications from other hosts', () => {
    expect(isBrowserPermissionAllowed('notifications', 'https://evil.com/')).toBe(false);
    expect(isBrowserPermissionAllowed('notifications', 'https://web.whatsapp.com.evil.com/')).toBe(false);
  });

  it('rejects non-notification permissions even on WhatsApp Web', () => {
    expect(isBrowserPermissionAllowed('media', 'https://web.whatsapp.com/')).toBe(false);
    expect(isBrowserPermissionAllowed('geolocation', 'https://web.whatsapp.com/')).toBe(false);
  });

  it('rejects malformed or non-https requesting URLs', () => {
    expect(isBrowserPermissionAllowed('notifications', 'not a url')).toBe(false);
    expect(isBrowserPermissionAllowed('notifications', 'http://web.whatsapp.com/')).toBe(false);
  });
});
