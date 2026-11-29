// Synthetic center + isolated Electron profile + real ONLINE/website IPC. No real account data.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID, generateKeyPairSync, sign, createPublicKey } = require('node:crypto');
const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
const http = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { buildSync } = require('esbuild');

const runtime = process.env.CODEX_NODE_PACKAGES;
if (!runtime) throw new Error('CODEX_NODE_PACKAGES must point to the bundled packages');
const { _electron } = require(path.join(runtime, 'playwright'));
const root = process.cwd();
const out = path.join(root, '.work', 'leads-browser-desktop');
mkdirSync(out, { recursive: true });
const bundle = path.join(out, 'main.cjs');
const catalogBundle = path.join(out, 'websites.cjs');
buildSync({
  entryPoints: ['tests/fixtures/leads-browser-desktop.ts'],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
});
buildSync({
  stdin: {
    contents: "export { WEBSITE_CATALOG } from './src/shared/websites';",
    resolveDir: root,
    sourcefile: 'websites-catalog.ts',
    loader: 'ts',
  },
  outfile: catalogBundle,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
});
const { WEBSITE_CATALOG } = require(catalogBundle);

const identity = {
  userId: randomUUID(),
  displayName: 'Synthetic Sales',
  email: 'synthetic.sales@example.invalid',
  emailVerified: true,
  identityAdmin: false,
  crmRoles: ['sales'],
  crmCapabilities: ['leads.claim', 'leads.develop'],
  mustChangePassword: false,
};
const privateKey = generateKeyPairSync('ed25519').privateKey;
const ok = data => ({ ok: true, data });
const fail = (code, message) => ({ ok: false, error: { code, message } });
const requests = [];
let center;
let base = '';

function grant() {
  const timestamp = Date.now();
  const payload = JSON.stringify({
    version: 1,
    audience: 'prospector-local',
    issuer: base,
    issuedAt: new Date(timestamp).toISOString(),
    expiresAt: new Date(timestamp + 72 * 60 * 60 * 1000).toISOString(),
    identity,
  });
  return {
    payload,
    signature: sign(null, Buffer.from(payload), privateKey).toString('base64url'),
    publicKey: createPublicKey(privateKey).export({ format: 'pem', type: 'spki' }).toString(),
  };
}

function emptyPage() {
  return { items: [], total: 0, nextCursor: '0', hasMore: false };
}

async function startCenter() {
  center = http.createServer(async (request, response) => {
    let raw = '';
    for await (const part of request) raw += part;
    const url = new URL(request.url, base || 'http://127.0.0.1');
    requests.push({ method: request.method, path: `${url.pathname}${url.search}`, at: Date.now() });
    let result;
    if (url.pathname === '/api/auth/desktop/login' || url.pathname === '/api/auth/desktop/refresh') {
      result = ok({
        token: randomBytes(32).toString('base64url'),
        refreshToken: randomBytes(32).toString('base64url'),
        identity,
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
        offlineAccess: grant(),
      });
    } else if (url.pathname === '/api/auth/desktop/me') {
      result = ok(identity);
    } else if (url.pathname === '/api/crm/bootstrap') {
      result = ok({
        userId: identity.userId,
        capabilities: identity.crmCapabilities,
        scope: 'own',
        summary: { mine: 0, pool: 0 },
        feedCursor: '0',
      });
    } else if (url.pathname === '/api/crm/contacts') {
      result = ok({ items: [], total: 0 });
    } else if (url.pathname === '/api/crm/tasks') {
      result = ok({ items: [], total: 0 });
    } else if (url.pathname === '/api/crm/notifications') {
      result = ok({ items: [], nextCursor: '0', hasMore: false });
    } else if (url.pathname === '/api/crm/feed') {
      result = ok({ items: [], nextCursor: '0', hasMore: false });
    } else if (url.pathname === '/api/crm/team-context') {
      result = ok({
        team: null,
        incomingInvitations: [],
        outgoingInvitations: [],
        canCreate: false,
        canAdmin: false,
        isSuperAdmin: false,
        adminTeams: [],
        organization: { company: null, visibleUnits: [] },
      });
    } else if (url.pathname.startsWith('/api/crm/')) {
      result = ok(emptyPage());
    } else if (url.pathname.endsWith('/logout')) {
      result = ok(undefined);
    } else {
      result = fail('NOT_FOUND', `Fixture endpoint absent: ${url.pathname}`);
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(result));
  });
  await new Promise(resolve => center.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${center.address().port}`;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function sameBounds(rendererBox, nativeBounds) {
  return ['x', 'y', 'width', 'height'].map(key => ({
    key,
    renderer: rendererBox[key],
    native: nativeBounds[key],
    delta: Math.abs(rendererBox[key] - nativeBounds[key]),
  }));
}

async function nativeSnapshot(app) {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(win => ({
    title: win.getTitle(),
    visible: win.isVisible(),
    focused: win.isFocused(),
    bounds: win.getBounds(),
    contentBounds: win.getContentBounds(),
    webContentsUrl: win.webContents.getURL(),
    views: win.contentView.children.map(view => {
      let url = '';
      let bounds = null;
      let visible = null;
      let error = null;
      try { url = view.webContents?.getURL?.() || ''; } catch (caught) { error = String(caught); }
      try { bounds = typeof view.getBounds === 'function' ? view.getBounds() : null; } catch (caught) { error = String(caught); }
      try { visible = typeof view.getVisible === 'function' ? view.getVisible() : null; } catch (caught) { error = String(caught); }
      return { url, bounds, visible, error };
    }),
  })));
}

function websiteView(snapshot) {
  for (const win of snapshot) {
    const view = win.views.find(item => item.url.startsWith('https://waimao.office.163.com'));
    if (view) return { ...view, window: win };
  }
  return null;
}

async function waitForWebsiteView(app, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = [];
  let latest = null;
  while (Date.now() < deadline) {
    snapshot = await nativeSnapshot(app);
    latest = websiteView(snapshot);
    if (latest?.visible === true) return { view: latest, snapshot };
    await sleep(250);
  }
  return { view: latest, snapshot };
}

async function waitForNoWebsiteView(app, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = [];
  while (Date.now() < deadline) {
    snapshot = await nativeSnapshot(app);
    if (!websiteView(snapshot)) return snapshot;
    await sleep(200);
  }
  return snapshot;
}

async function rendererBounds(page) {
  const box = await page.locator('[data-testid="website-browser-host"]').boundingBox();
  assert.ok(box, 'website-browser-host has no bounding box');
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}

async function websiteContent(app) {
  return app.evaluate(async ({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      const view = win.contentView.children.find(item => {
        try { return item.webContents?.getURL?.().startsWith('https://waimao.office.163.com'); } catch { return false; }
      });
      if (!view) continue;
      const contents = view.webContents;
      const document = await contents.executeJavaScript(`({
        url: location.href,
        title: document.title,
        readyState: document.readyState,
        text: (document.body?.innerText || '').slice(0, 1000),
        htmlLength: document.documentElement?.outerHTML.length || 0,
        inputs: document.querySelectorAll('input').length,
        buttons: document.querySelectorAll('button').length
      })`);
      const image = await contents.capturePage();
      return { document, png: image.toPNG().toString('base64') };
    }
    return null;
  });
}

function assertBoundsClose(name, renderer, native) {
  const deltas = sameBounds(renderer, native);
  assert.ok(deltas.every(item => item.delta <= 3), `${name}: bounds differ by more than 3px: ${JSON.stringify(deltas)}`);
  return deltas;
}

async function main() {
  const report = {
    startedAt: new Date().toISOString(),
    success: false,
    currentStep: 'build-center',
    assertions: [],
    screenshots: {},
    centerRequests: requests,
    error: null,
  };
  const profile = mkdtempSync(path.join(tmpdir(), 'prospector-leads-browser-'));
  const pageErrors = [];
  let app;
  let page;
  const pass = (name, details = {}) => {
    report.assertions.push({ name, status: 'passed', details });
    console.log(`PASS ${name}`);
  };
  try {
    report.currentStep = 'start-center';
    await startCenter();
    pass('synthetic center listening', { base });

    report.currentStep = 'launch-electron';
    const env = { ...process.env, SMOKE_PROFILE: profile, SMOKE_ROUTE: '/leads/navigation', NODE_PATH: path.join(root, 'node_modules'), NODE_OPTIONS: '' };
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'PROSPECTOR_DEV_PROFILE', 'PROSPECTOR_DEV_AUTOLOGIN']) delete env[key];
    app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [bundle], cwd: root, env });
    page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => pageErrors.push(error.message));
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setAlwaysOnTop(false);
      win.webContents.setBackgroundThrottling(false);
      win.show();
      win.focus();
    });
    report.currentStep = 'login';
    const login = await page.evaluate(({ base, email }) => window.api.invoke('online:login', {
      baseUrl: base,
      email,
      password: 'SyntheticFixture1',
      remember: true,
    }), { base, email: identity.email });
    assert.equal(login.ok, true, login.error?.message);
    pass('online:login', { userId: login.data?.userId });

    report.currentStep = 'open-navigation';
    await page.locator('.sidebar-account').waitFor();
    await page.evaluate(() => { window.location.hash = '#/leads/navigation'; });
    await page.locator('.website-directory').waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.getByText('线索', { exact: true }).first().isVisible(), true);
    assert.equal(await page.getByText('导航网站', { exact: true }).first().isVisible(), true);
    assert.equal(await page.getByText('查询器', { exact: true }).first().isVisible(), true);
    const queryButton = page.locator('button[aria-label="查询器，暂未开放"]');
    assert.equal(await queryButton.count(), 1);
    assert.equal(await queryButton.isDisabled(), true);
    pass('leads navigation labels', { queryerDisabled: true });

    report.currentStep = 'catalog';
    assert.equal(await page.locator('.website-directory-card').count(), WEBSITE_CATALOG.length);
    const search = page.getByRole('searchbox', { name: '搜索网站' });
    await search.fill('外贸通');
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.website-directory-card').count(), 1);
    assert.match(await page.locator('.website-directory-card').innerText(), /网易外贸通/);
    pass('website catalog and search', { catalogSize: WEBSITE_CATALOG.length });
    await search.fill('');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.website-directory-card').count(), WEBSITE_CATALOG.length);
    const directoryShot = path.join(out, 'leads-navigation.png');
    await page.screenshot({ path: directoryShot });
    report.screenshots.directory = directoryShot;

    report.currentStep = 'open-waimao';
    await page.locator('.website-directory-card').filter({ hasText: '网易外贸通' }).click();
    await page.locator('.website-browser-page').waitFor();
    const loaded = await waitForWebsiteView(app, 30000);
    report.nativeAfterOpen = loaded.snapshot;
    assert.ok(loaded.view, `No waimao WebContentsView appeared. Views=${JSON.stringify(loaded.snapshot)}`);
    assert.equal(loaded.view.visible, true, `waimao view is not visible: ${JSON.stringify(loaded.view)}`);
    assert.ok(loaded.view.bounds?.width > 100 && loaded.view.bounds?.height > 100, `waimao view bounds too small: ${JSON.stringify(loaded.view.bounds)}`);
    pass('waimao WebContentsView loaded', { url: loaded.view.url, bounds: loaded.view.bounds });
    await page.waitForTimeout(800);
    const content = await websiteContent(app);
    assert.ok(content, 'waimao WebContentsView disappeared before content inspection');
    assert.match(content.document.url, /^https:\/\/waimao\.office\.163\.com/);
    assert.equal(content.document.readyState, 'complete');
    assert.ok(content.document.htmlLength > 200, `waimao document is unexpectedly empty: ${JSON.stringify(content.document)}`);
    const viewShot = path.join(out, 'browser-page-view.png');
    writeFileSync(viewShot, Buffer.from(content.png, 'base64'));
    report.screenshots.browserView = viewShot;
    pass('waimao DOM and WebContentsView capture', {
      title: content.document.title,
      readyState: content.document.readyState,
      htmlLength: content.document.htmlLength,
      text: content.document.text.slice(0, 200),
      inputs: content.document.inputs,
      buttons: content.document.buttons,
    });

    report.currentStep = 'bounds-wide';
    const wideRenderer = await rendererBounds(page);
    const wideDeltas = assertBoundsClose('wide bounds', wideRenderer, loaded.view.bounds);
    pass('renderer/native bounds before resize', { renderer: wideRenderer, native: loaded.view.bounds, deltas: wideDeltas });
    const browserShot = path.join(out, 'browser-page.png');
    await page.screenshot({ path: browserShot });
    report.screenshots.browser = browserShot;
    try {
      const nativePng = await app.evaluate(async ({ BrowserWindow }) => {
        const image = await BrowserWindow.getAllWindows()[0].capturePage();
        return image.toPNG().toString('base64');
      });
      const nativeShot = path.join(out, 'browser-page-native.png');
      writeFileSync(nativeShot, Buffer.from(nativePng, 'base64'));
      report.screenshots.browserNative = nativeShot;
      report.warnings = [
        ...(report.warnings || []),
        'BrowserWindow.capturePage saved the application shell but did not compose the child WebContentsView; browser-page-view.png is the real third-party page capture.',
      ];
      pass('BrowserWindow.capturePage saved', { path: nativeShot });
    } catch (error) {
      report.warnings = [...(report.warnings || []), `capturePage failed: ${error instanceof Error ? error.message : String(error)}`];
    }

    report.currentStep = 'account-menu-occlusion';
    const account = page.locator('.sidebar-account');
    await account.click();
    await page.locator('.ant-dropdown:not(.ant-dropdown-hidden)').waitFor();
    await page.waitForTimeout(300);
    let occluded = websiteView(await nativeSnapshot(app));
    assert.ok(occluded, 'waimao view disappeared while account menu opened');
    assert.equal(occluded.visible, false, `waimao view should hide under account menu: ${JSON.stringify(occluded)}`);
    pass('account menu hides native view', { visible: false });

    report.currentStep = 'account-menu-close';
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    let restored = websiteView(await nativeSnapshot(app));
    let closeMethod = 'Escape';
    if (!restored?.visible) {
      await account.click();
      closeMethod = 'account-button';
      await page.waitForTimeout(300);
      restored = websiteView(await nativeSnapshot(app));
    }
    assert.ok(restored, 'waimao view disappeared after closing account menu');
    assert.equal(restored.visible, true, `waimao view did not return: ${JSON.stringify(restored)}`);
    pass('closing account menu restores native view', { method: closeMethod });

    report.currentStep = 'resize-1040x660';
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1040, 660));
    await page.waitForTimeout(300);
    const narrowRenderer = await rendererBounds(page);
    const narrowNative = websiteView(await nativeSnapshot(app));
    assert.ok(narrowNative, 'waimao view missing after resize');
    assert.equal(narrowNative.visible, true);
    const narrowDeltas = assertBoundsClose('1040x660 bounds', narrowRenderer, narrowNative.bounds);
    pass('bounds after 1040x660 resize', { renderer: narrowRenderer, native: narrowNative.bounds, deltas: narrowDeltas });

    report.currentStep = 'leave-browser-page';
    await page.locator('.sidebar-team-subitem').filter({ hasText: '导航网站' }).click();
    await page.locator('.website-directory').waitFor();
    const afterLeave = await waitForNoWebsiteView(app, 8000);
    report.nativeAfterLeave = afterLeave;
    assert.equal(websiteView(afterLeave), null, `waimao view still attached: ${JSON.stringify(afterLeave)}`);
    pass('leaving browser page removes WebContentsView');

    report.success = true;
    report.currentStep = 'complete';
  } catch (error) {
    report.error = {
      step: report.currentStep,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : null,
    };
    if (page) {
      report.diagnostics = {
        rendererUrl: page.url(),
        body: await page.locator('body').innerText().catch(() => '').then(text => text.slice(0, 4000)),
        pageErrors,
      };
    }
    if (app) {
      report.diagnostics = {
        ...(report.diagnostics || {}),
        pageErrors,
        windows: await nativeSnapshot(app).catch(caught => [{ error: String(caught) }]),
      };
    }
  } finally {
    if (app) await app.close().catch(() => null);
    if (center) await new Promise(resolve => center.close(resolve));
    const resolvedProfile = path.resolve(profile);
    if (path.dirname(resolvedProfile).toLowerCase() === path.resolve(tmpdir()).toLowerCase()) {
      rmSync(resolvedProfile, { recursive: true, force: true });
    }
    report.finishedAt = new Date().toISOString();
    report.profile = profile;
    const reportPath = path.join(out, 'report.json');
    writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ success: report.success, step: report.currentStep, error: report.error, assertions: report.assertions.length, screenshots: report.screenshots, report: reportPath }, null, 2));
    if (!report.success) process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
