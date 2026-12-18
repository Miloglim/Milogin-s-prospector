import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { brandTheme } from '../../src/renderer/lib/brand-theme';

const root = resolve(__dirname, '../..');

describe('Prospector design system', () => {
  it('uses one accessible action color and consistent control sizing', () => {
    const light = brandTheme(false);
    const dark = brandTheme(true);

    expect(light.token).toMatchObject({ colorPrimary: '#0f766e', controlHeight: 32, controlHeightSM: 28 });
    expect(dark.token).toMatchObject({ colorPrimary: '#2dd4bf', controlHeight: 32, controlHeightSM: 28 });
    expect(light.components?.Button).toMatchObject({
      fontWeight: 500,
      primaryColor: '#ffffff',
      primaryShadow: 'none',
      defaultShadow: 'none',
      contentFontSize: 13,
    });
    expect(dark.components?.Button).toMatchObject({ primaryColor: '#062d2a' });
  });

  it('keeps one primary inbox action and neutral secondary controls', () => {
    const inbox = readFileSync(resolve(root, 'src/renderer/pages/inbox/InboxList.tsx'), 'utf8');
    const css = readFileSync(resolve(root, 'src/renderer/global.css'), 'utf8');
    const folderIndex = inbox.indexOf('className="inbox-detail-label-trigger"');
    const primaryReplyIndex = inbox.indexOf('className="inbox-detail-reply is-primary"');

    expect(folderIndex).toBeGreaterThan(-1);
    expect(primaryReplyIndex).toBeGreaterThan(folderIndex);
    expect(css).toMatch(/\.inbox-detail-reply\.is-primary\s*\{[^}]*margin-left:\s*auto;[^}]*background:\s*var\(--workspace-action\);/s);
    expect(css).toMatch(/\.inbox-detail-label-trigger,[\s\S]*?border-radius:\s*6px;[\s\S]*?font-size:\s*11px;/);
  });

  it('keeps operation feedback out of the title guide and highlights jumped mail', () => {
    const css = readFileSync(resolve(root, 'src/renderer/global.css'), 'utf8');
    expect(css).toMatch(/\.ant-message\s*\{[^}]*top:\s*auto\s*!important;[^}]*bottom:\s*18px\s*!important;/s);
    expect(css).toMatch(/\.inbox-clean-row\.is-jump-target[\s\S]*?inbox-target-pulse/);
  });

  it('limits routine feedback to one short-lived message', () => {
    const main = readFileSync(resolve(root, 'src/renderer/main.tsx'), 'utf8');
    const app = readFileSync(resolve(root, 'src/renderer/App.tsx'), 'utf8');
    expect(main).toContain('message.config({ maxCount: 1, duration: 1.4 })');
    expect(app).toContain('<AntApp message={{ maxCount: 1, duration: 1.4 }}>');
  });
});
