import { expect, it } from 'vitest';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const maybeIt = process.env.QYN_OS_E2E === '1' ? it : it.skip;

maybeIt('真实 Electron SQLite、中心登录与 QYN OS 邮件分析闭环', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-qyn-os-mail-'));
  try {
    const profile = path.join(sandbox, 'profile');
    const runner = path.join(sandbox, 'dist', 'qyn-os-mail-e2e.cjs');
    await build({
      entryPoints: ['tests/fixtures/qyn-os-mail-e2e.ts'],
      outfile: runner,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      packages: 'external',
    });
    const output = execFileSync(require('electron') as string, [runner], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        PROSPECTOR_DEV_PROFILE: profile,
        PROSPECTOR_CENTER_URL: 'http://127.0.0.1:55844',
        PROSPECTOR_LOCAL_AI: '0',
        PROSPECTOR_MAIL_AI_MODE: 'live',
        QYN_OS_E2E_CENTER_URL: 'http://127.0.0.1:55844',
        QYN_OS_E2E_CREDENTIAL_FILE: path.resolve('.work/pg-crm/online-fixtures.json'),
        NODE_PATH: path.resolve('node_modules'),
      },
      cwd: path.resolve('.'),
      encoding: 'utf8',
      timeout: 210_000,
      windowsHide: true,
    });
    expect(output).toContain('QYN_OS_MAIL_E2E_OK');
    expect(output).toContain('"source":"qyn-os"');
    expect(output).toContain('"analyzer_version":"qyn-os-email-v1"');
    expect(output).toContain('"category":"quote_request"');
  } finally {
    const target = path.resolve(sandbox);
    if (path.dirname(target) !== path.resolve(os.tmpdir()) || !path.basename(target).startsWith('prospector-qyn-os-mail-')) {
      throw new Error('Unsafe sandbox cleanup path');
    }
    fs.rmSync(target, { recursive: true, force: true });
  }
}, 240_000);
