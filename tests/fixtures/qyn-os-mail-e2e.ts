import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { initDatabase, runMigrations, getRawDb, closeDatabase } from '../../src/main/db';
import { setCenterAiSessionProvider } from '../../src/main/services/center-ai-session.service';
import { createInboxAnalysisService } from '../../src/main/services/inbox-analysis.service';

const centerBase = process.env.QYN_OS_E2E_CENTER_URL || 'http://127.0.0.1:55844';
const fixtureFile = process.env.QYN_OS_E2E_CREDENTIAL_FILE || '';
const email = 'buyer@example.test';

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function login(): Promise<string> {
  const fixtures = JSON.parse(readFileSync(fixtureFile, 'utf8')) as {
    accounts?: Array<{ email?: string; password?: string }>;
  };
  const account = fixtures.accounts?.find(item => item.email === 'agent-admin@example.invalid');
  if (!account?.password) throw new Error('测试中心管理员夹具不存在');
  const response = await fetch(`${centerBase}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  const payload = await response.json() as { ok?: boolean; data?: { token?: string } };
  if (!response.ok || payload.ok !== true || !payload.data?.token) throw new Error(`测试中心登录失败 HTTP ${response.status}`);
  return payload.data.token;
}

async function run(): Promise<void> {
  const token = await login();
  setCenterAiSessionProvider(() => ({ baseUrl: centerBase, accessToken: token }));
  await initDatabase();
  runMigrations();

  const db = getRawDb();
  db.prepare('INSERT INTO email_accounts(id,email,encrypted_pass) VALUES(1,?,?)').run('sales@example.test', 'fixture');
  db.prepare(`INSERT INTO inbox_messages
    (id,account_id,message_id,from_email,subject,body_preview,classification,my_role,received_at)
    VALUES(501,1,?,?,?,?,?,?,?)`).run(
    'qyn-os-e2e-501@local',
    email,
    'RFQ Shanghai to Santos',
    'Please quote 2x40HQ. Cargo ready next week.',
    'replied',
    'to',
    new Date().toISOString(),
  );

  const service = createInboxAnalysisService();
  try {
    assert.equal(service.enqueueRecent(1), 1);
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      const row = db.prepare('SELECT status,source,analyzer_version,category,priority,summary,error FROM inbox_mail_analyses WHERE message_id=501').get() as Record<string, unknown> | undefined;
      if (row?.status === 'ready') {
        assert.equal(row.source, 'qyn-os');
        assert.equal(row.analyzer_version, 'qyn-os-email-v1');
        assert.equal(row.category, 'quote_request');
        process.stdout.write(`QYN_OS_MAIL_E2E_OK ${JSON.stringify(row)}\n`);
        return;
      }
      if (row?.status === 'failed') throw new Error(`邮件分析失败: ${String(row.error || 'unknown')}`);
      await sleep(500);
    }
    throw new Error('邮件分析超时');
  } finally {
    service.stop();
    setCenterAiSessionProvider(null);
    closeDatabase();
  }
}

run().catch(error => {
  process.stderr.write(`QYN_OS_MAIL_E2E_FAILED ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
