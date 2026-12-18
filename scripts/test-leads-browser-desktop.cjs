// Synthetic center + isolated Electron profile + real ONLINE/website IPC. No real account data.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID, generateKeyPairSync, sign, createPublicKey, createHash } = require('node:crypto');
const { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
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
const fixturePath = path.join(root, 'tests', 'fixtures', 'leads-browser-desktop.ts');
const fixtureSource = readFileSync(fixturePath, 'utf8');
const fixtureWithStorage = fixtureSource.replace(
  'const controller = new WebsiteBrowserController({',
  'const controller = new WebsiteBrowserController({\n  getStorageDir: () => app.getPath("userData"),',
);
if (fixtureWithStorage === fixtureSource) {
  throw new Error('Could not inject the website tab storage directory into the desktop fixture');
}
buildSync({
  stdin: {
    contents: fixtureWithStorage,
    resolveDir: path.dirname(fixturePath),
    sourcefile: 'leads-browser-desktop.ts',
    loader: 'ts',
  },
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
  crmCapabilities: ['leads.create', 'leads.claim', 'leads.develop'],
  mustChangePassword: false,
};
const privateKey = generateKeyPairSync('ed25519').privateKey;
const ok = data => ({ ok: true, data });
const fail = (code, message) => ({ ok: false, error: { code, message } });
const requests = [];
const candidateId = '11111111-1111-1111-1111-111111111111';
let candidateStatus = 'new';
let candidateCustomers = 0;
const candidate = {
  id: candidateId,
  comId: 'a'.repeat(32),
  companyName: 'Synthetic Candidate Forwarder',
  country: 'BR',
  role: 'buyer',
  segment: 'overseas-agent',
  emails: ['buyer@candidate.invalid'],
  phones: ['+55 11 5555 0101'],
  address: 'Sao Paulo',
  tradeSummary: { source: 'fixture', shipments: 12 },
  status: 'new',
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
};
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
    requests.push({ method: request.method, path: `${url.pathname}${url.search}`, at: Date.now(), body: raw.slice(0, 4000) });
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
        summary: { mine: candidateCustomers, pool: 0 },
        feedCursor: '0',
      });
    } else if (url.pathname === '/api/crm/lead-candidates' && request.method === 'GET') {
      const status = url.searchParams.get('status') ?? '';
      const visible = (!status || status === candidateStatus) && candidateStatus !== 'converted';
      result = ok({ items: visible ? [{ ...candidate, status: candidateStatus }] : [], total: visible ? 1 : 0 });
    } else if (url.pathname === `/api/crm/lead-candidates/${candidateId}/status` && request.method === 'POST') {
      const body = raw ? JSON.parse(raw) : {};
      candidateStatus = body.status;
      result = ok({ ...candidate, status: candidateStatus });
    } else if (url.pathname === '/api/crm/leads' && request.method === 'POST') {
      const body = raw ? JSON.parse(raw) : {};
      candidateCustomers += 1;
      const contacts = (body.contacts ?? []).map((contact, index) => ({
        contactId: 100 + index,
        email: contact.email,
        phone: contact.phone,
        name: contact.email,
        country: body.country,
      }));
      result = ok({
        customerId: 'synthetic-candidate-customer',
        companyName: body.companyName,
        country: body.country,
        version: 1,
        state: 'owned',
        origin: 'personal',
        ownerUserId: identity.userId,
        source: body.source,
        sourceDetail: body.sourceDetail,
        customerKey: 'synthetic-candidate-customer',
        stage: 'cold',
        contactCount: contacts.length,
        contacts,
        activities: [],
        canEdit: true,
        canFollowup: true,
        canAssign: false,
      });
    } else if (url.pathname === '/api/crm/contacts') {
      const items = candidateCustomers ? [{
        contactId: 100,
        customerId: 'synthetic-candidate-customer',
        companyId: 100,
        companyName: candidate.companyName,
        email: candidate.emails[0],
        firstName: 'Candidate',
        lastName: 'Buyer',
        country: candidate.country,
        stage: 'cold',
        status: '',
        tags: [],
        touchStatus: 'uncontacted',
        origin: 'personal',
        state: 'owned',
        ownerUserId: identity.userId,
        relationshipStage: 'cold',
        canEdit: true,
        canFollowup: true,
        canAssign: false,
        canDelete: false,
        canSendMail: true,
        permissions: { editableFields: [], canFollowup: true, canChangeStage: true, canSendMail: true, canShare: false },
      }] : [];
      result = ok({ items, total: items.length });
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
    } else if (url.pathname === '/api/crm/imports') {
      const body = raw ? JSON.parse(raw) : {};
      const rows = Array.isArray(body.rows) ? body.rows : [];
      result = ok({
        batchId: `smoke-import-${Date.now()}`,
        version: 1,
        rows: rows.map((row, index) => ({
          rowId: `row-${index + 1}`,
          index,
          status: 'created',
          companyName: row.companyName,
          email: row.email,
        })),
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
      let zoomFactor = null;
      let error = null;
      try { url = view.webContents?.getURL?.() || ''; } catch (caught) { error = String(caught); }
      try { bounds = typeof view.getBounds === 'function' ? view.getBounds() : null; } catch (caught) { error = String(caught); }
      try { visible = typeof view.getVisible === 'function' ? view.getVisible() : null; } catch (caught) { error = String(caught); }
      try { zoomFactor = view.webContents?.getZoomFactor?.() ?? null; } catch (caught) { error = String(caught); }
      return { url, bounds, visible, zoomFactor, error };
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
    await ensureWindowActive(app);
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
    await ensureWindowActive(app);
    snapshot = await nativeSnapshot(app);
    if (!websiteView(snapshot)) return snapshot;
    await sleep(200);
  }
  return snapshot;
}

function nativeViews(snapshot) {
  return snapshot.flatMap(win => win.views.map(view => ({ ...view, window: win })));
}

async function waitForNativeViews(app, predicate, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = [];
  let views = [];
  while (Date.now() < deadline) {
    await ensureWindowActive(app);
    snapshot = await nativeSnapshot(app);
    views = nativeViews(snapshot);
    if (predicate(views)) return { views, snapshot };
    await sleep(200);
  }
  return { views, snapshot };
}

async function waitForJsonFile(file, predicate, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  let raw = '';
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      try {
        raw = readFileSync(file, 'utf8');
        const parsed = JSON.parse(raw);
        if (predicate(parsed)) return { parsed, raw };
      } catch (error) {
        raw = error instanceof Error ? error.message : String(error);
      }
    }
    await sleep(100);
  }
  return { parsed: null, raw };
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

function overlapSize(left, right) {
  return {
    width: Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x)),
    height: Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y)),
  };
}

async function ensureWindowActive(app) {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.setAlwaysOnTop(false);
    win.show();
    win.moveTop();
    win.focus();
  });
  await sleep(150);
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
  const consoleErrors = [];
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
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push({ text: message.text(), location: message.location() });
    });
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
    pass('leads navigation labels', { queryerVisible: true });

    report.currentStep = 'catalog';
    assert.equal(await page.locator('.website-directory-card').count(), WEBSITE_CATALOG.length);
    const waimaoCard = page.locator('.website-directory-card').filter({ hasText: '网易外贸通' });
    const waimaoBadge = waimaoCard.locator('.website-directory-tool');
    assert.equal(await waimaoBadge.count(), 1);
    assert.equal(await waimaoBadge.getAttribute('title'), '客户线索整理');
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
    await ensureWindowActive(app);
    let loaded = await waitForWebsiteView(app, 30000);
    report.nativeAfterOpen = loaded.snapshot;
    assert.ok(loaded.view, `No waimao WebContentsView appeared. Views=${JSON.stringify(loaded.snapshot)}`);
    assert.equal(loaded.view.visible, true, `waimao view is not visible: ${JSON.stringify(loaded.view)}`);
    assert.ok(loaded.view.bounds?.width > 100 && loaded.view.bounds?.height > 100, `waimao view bounds too small: ${JSON.stringify(loaded.view.bounds)}`);
    assert.ok(loaded.view.zoomFactor >= 0.5 && loaded.view.zoomFactor <= 0.93, `unexpected default zoom: ${loaded.view.zoomFactor}`);
    pass('waimao WebContentsView loaded', { url: loaded.view.url, bounds: loaded.view.bounds, zoomFactor: loaded.view.zoomFactor });

    report.currentStep = 'sidebar-collapse-clearance';
    await ensureWindowActive(app);
    const collapseButton = page.getByTestId('sidebar-collapse');
    const collapseButtonBox = await collapseButton.boundingBox();
    assert.ok(collapseButtonBox, 'sidebar collapse button has no renderer bounds');
    const collapseOverlap = overlapSize(collapseButtonBox, loaded.view.bounds);
    assert.ok(
      collapseOverlap.width === 0 || collapseOverlap.height === 0,
      `sidebar collapse button overlaps the active WebContentsView: ${JSON.stringify({ button: collapseButtonBox, native: loaded.view.bounds, overlap: collapseOverlap })}`,
    );
    pass('sidebar collapse button clears native view', {
      button: collapseButtonBox,
      native: loaded.view.bounds,
      overlap: collapseOverlap,
    });

    const collapseGeometry = await page.evaluate(() => {
      const button = document.querySelector('[data-testid="sidebar-collapse"]');
      const aside = button?.closest('aside');
      if (!button || !aside) return null;
      const b = button.getBoundingClientRect();
      const a = aside.getBoundingClientRect();
      return { buttonRight: b.right, asideRight: a.right, buttonLeft: b.left, asideLeft: a.left };
    });
    assert.ok(collapseGeometry, 'sidebar collapse button or aside has no geometry');
    assert.ok(
      collapseGeometry.buttonRight > collapseGeometry.asideRight - 1,
      `sidebar collapse button does not project past sidebar right edge: ${JSON.stringify(collapseGeometry)}`,
    );
    pass('sidebar collapse button projects past sidebar edge', collapseGeometry);

    const sidebarWidth = () => page.evaluate(() => (
      document.querySelector('[data-testid="sidebar-collapse"]')?.closest('aside')?.getBoundingClientRect().width ?? 0
    ));
    const expandedSidebarWidth = await sidebarWidth();
    assert.ok(expandedSidebarWidth > 200, `expanded sidebar width is unexpected: ${expandedSidebarWidth}`);
    await collapseButton.click();
    await page.waitForFunction(() => (
      (document.querySelector('[data-testid="sidebar-collapse"]')?.closest('aside')?.getBoundingClientRect().width ?? 0) <= 65
    ), undefined, { timeout: 5000 });
    const collapsedSidebarWidth = await sidebarWidth();
    assert.ok(
      collapsedSidebarWidth < expandedSidebarWidth - 100,
      `sidebar did not collapse: expanded=${expandedSidebarWidth} collapsed=${collapsedSidebarWidth}`,
    );
    await collapseButton.click();
    await page.waitForFunction(expected => (
      Math.abs((document.querySelector('[data-testid="sidebar-collapse"]')?.closest('aside')?.getBoundingClientRect().width ?? 0) - expected) <= 1
    ), expandedSidebarWidth, { timeout: 5000 });
    const restoredSidebarWidth = await sidebarWidth();
    assert.ok(
      Math.abs(restoredSidebarWidth - expandedSidebarWidth) <= 1,
      `sidebar did not restore: expanded=${expandedSidebarWidth} restored=${restoredSidebarWidth}`,
    );
    pass('sidebar collapse button remains clickable', {
      expanded: expandedSidebarWidth,
      collapsed: collapsedSidebarWidth,
      restored: restoredSidebarWidth,
    });

    await page.waitForTimeout(800);
    await ensureWindowActive(app);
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

    report.currentStep = 'contact-parser-auto-detection';
    await page.waitForTimeout(2500);
    const autoDetectedPanel = await page.locator('.contact-parser-panel:not([hidden])').count();
    const autoDetectedToast = await page.locator('.contact-parser-toast.is-visible').count();
    assert.equal(autoDetectedPanel, 0, 'login page should not auto-open the contact parser');
    assert.equal(autoDetectedToast, 0, 'login page should not show a contact recognition toast');
    pass('login page does not auto-open contact parser', { panelVisible: false, toastVisible: false });

    report.currentStep = 'tabs-open-second';
    await ensureWindowActive(app);
    await page.locator('.website-browser-tab-add').click();
    await page.locator('.website-directory').waitFor();
    const afterTabDirectory = await waitForNativeViews(app, views => {
      const waimao = views.find(view => view.url.startsWith('https://waimao.office.163.com'));
      return views.length === 1 && waimao?.visible === false;
    }, 8000);
    const hiddenWaimao = afterTabDirectory.views.find(view => view.url.startsWith('https://waimao.office.163.com'));
    report.nativeAfterTabDirectory = afterTabDirectory.snapshot;
    assert.equal(afterTabDirectory.views.length, 1, `leaving the browser page should keep one hibernated view: ${JSON.stringify(afterTabDirectory.views)}`);
    assert.ok(hiddenWaimao, `waimao view should be retained while hidden: ${JSON.stringify(afterTabDirectory.views)}`);
    assert.equal(hiddenWaimao.visible, false, `waimao view should be hidden while on the directory page: ${JSON.stringify(hiddenWaimao)}`);
    await page.locator('.website-directory-card').filter({ hasText: '世界贸易组织' }).click();
    await page.locator('.website-browser-page').waitFor();
    await ensureWindowActive(app);
    const secondTabState = await waitForNativeViews(app, views => {
      const waimao = views.find(view => view.url.startsWith('https://waimao.office.163.com'));
      const wto = views.find(view => view.url.includes('wto.org'));
      return views.length === 2 && waimao?.visible === false && wto?.visible === true;
    }, 30000);
    const secondTabWaimao = secondTabState.views.find(view => view.url.startsWith('https://waimao.office.163.com'));
    const secondTabWto = secondTabState.views.find(view => view.url.includes('wto.org'));
    report.nativeAfterSecondTab = secondTabState.snapshot;
    assert.equal(secondTabState.views.length, 2, `expected 2 WebContentsViews: ${JSON.stringify(secondTabState.views)}`);
    assert.ok(secondTabWaimao, `waimao view missing after opening a second tab: ${JSON.stringify(secondTabState.views)}`);
    assert.ok(secondTabWto, `wto view missing after opening a second tab: ${JSON.stringify(secondTabState.views)}`);
    assert.equal(secondTabWaimao.visible, false, `waimao view should be hidden behind the new tab: ${JSON.stringify(secondTabWaimao)}`);
    assert.equal(secondTabWto.visible, true, `wto view should be the only visible tab: ${JSON.stringify(secondTabWto)}`);
    const twoTabCount = await page.locator('.website-browser-tab').count();
    const twoTabActiveCount = await page.locator('.website-browser-tab.is-active').count();
    const activeSecondTabText = (await page.locator('.website-browser-tab.is-active').innerText()).trim();
    assert.equal(twoTabCount, 2, 'tab bar should show two tab items');
    assert.equal(twoTabActiveCount, 1, 'tab bar should mark exactly one active tab');
    assert.doesNotMatch(activeSecondTabText, /网易外贸通/, `active tab should not be waimao: ${activeSecondTabText}`);
    pass('tabs open second site keeps only active view visible', {
      views: secondTabState.views.map(view => ({ url: view.url, visible: view.visible })),
      activeTab: activeSecondTabText,
      tabCount: twoTabCount,
    });

    report.currentStep = 'tabs-open-whatsapp';
    await ensureWindowActive(app);
    await page.locator('.website-browser-tab-add').click();
    await page.locator('.website-directory').waitFor();
    const whatsappDirectoryState = await waitForNativeViews(app, views => {
      const waimao = views.find(view => view.url.startsWith('https://waimao.office.163.com'));
      const wto = views.find(view => view.url.includes('wto.org'));
      return views.length === 2 && waimao?.visible === false && wto?.visible === false;
    }, 8000);
    assert.equal(whatsappDirectoryState.views.length, 2, `WhatsApp selection should start with two hibernated views: ${JSON.stringify(whatsappDirectoryState.views)}`);
    const whatsappSearch = page.getByRole('searchbox', { name: '搜索网站' });
    await whatsappSearch.fill('WhatsApp');
    await page.waitForTimeout(150);
    const whatsappCard = page.locator('.website-directory-card[data-site-id="whatsapp"]');
    assert.equal(await whatsappCard.count(), 1, 'WhatsApp card should be searchable from the website directory');
    assert.match(await whatsappCard.innerText(), /WhatsApp Web/);
    const whatsappPartition = `persist:prospector-website-browser-${createHash('sha256').update(`${base}|${identity.userId}`).digest('hex')}`;
    await app.evaluate(({ session, net }, partition) => {
      const html = '<!doctype html><html><head><title>WhatsApp Web</title></head><body><main>Synthetic WhatsApp smoke page</main></body></html>';
      session.fromPartition(partition).protocol.handle('https', request => {
        if (new URL(request.url).hostname === 'web.whatsapp.com') {
          return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        return net.fetch(request);
      });
    }, whatsappPartition);
    await whatsappCard.click();
    await page.locator('.website-browser-page').waitFor();
    await ensureWindowActive(app);
    const whatsappOpenState = await waitForNativeViews(app, views => {
      const whatsapp = views.find(view => view.url.startsWith('https://web.whatsapp.com/'));
      const waimao = views.find(view => view.url.startsWith('https://waimao.office.163.com'));
      const wto = views.find(view => view.url.includes('wto.org'));
      return views.length === 3 && whatsapp?.visible === true && waimao?.visible === false && wto?.visible === false;
    }, 30000);
    const whatsappView = whatsappOpenState.views.find(view => view.url.startsWith('https://web.whatsapp.com/'));
    assert.ok(whatsappView, `WhatsApp WebContentsView missing: ${JSON.stringify(whatsappOpenState.views)}`);
    assert.equal(whatsappView.visible, true, `WhatsApp view should be visible: ${JSON.stringify(whatsappView)}`);
    const whatsappTab = page.locator('.website-browser-tab').filter({ hasText: /WhatsApp/i });
    assert.equal(await whatsappTab.count(), 1, 'WhatsApp tab should be present before closing it');
    await whatsappTab.locator('.website-browser-tab-close').click();
    const whatsappClosedState = await waitForNativeViews(app, views => {
      const whatsapp = views.find(view => view.url.startsWith('https://web.whatsapp.com/'));
      const waimao = views.find(view => view.url.startsWith('https://waimao.office.163.com'));
      const wto = views.find(view => view.url.includes('wto.org'));
      return views.length === 2 && !whatsapp && waimao?.visible === false && wto?.visible === true;
    }, 30000);
    await page.waitForFunction(() => document.querySelectorAll('.website-browser-tab').length === 2);
    assert.equal(whatsappClosedState.views.length, 2, `closing WhatsApp should restore two views: ${JSON.stringify(whatsappClosedState.views)}`);
    pass('tabs WhatsApp opens from directory and closes back to previous tabs', {
      openedUrl: whatsappView.url,
      openedVisible: whatsappView.visible,
      remainingViews: whatsappClosedState.views.map(view => ({ url: view.url, visible: view.visible })),
    });

    report.currentStep = 'tabs-switch-back';
    await ensureWindowActive(app);
    await page.locator('.website-browser-tab').first().locator('[role="tab"]').click();
    const switchedTabState = await waitForNativeViews(app, views => {
      const waimao = views.find(view => view.url.startsWith('https://waimao.office.163.com'));
      const wto = views.find(view => view.url.includes('wto.org'));
      return views.length === 2 && waimao?.visible === true && wto?.visible === false;
    }, 30000);
    const switchedWaimao = switchedTabState.views.find(view => view.url.startsWith('https://waimao.office.163.com'));
    const switchedWto = switchedTabState.views.find(view => view.url.includes('wto.org'));
    report.nativeAfterTabSwitch = switchedTabState.snapshot;
    assert.equal(switchedTabState.views.length, 2, `switching tabs should keep both views: ${JSON.stringify(switchedTabState.views)}`);
    assert.ok(switchedWaimao, `waimao view missing after switching back: ${JSON.stringify(switchedTabState.views)}`);
    assert.ok(switchedWto, `wto view missing after switching back: ${JSON.stringify(switchedTabState.views)}`);
    assert.match(switchedWaimao.url, /^https:\/\/waimao\.office\.163\.com/);
    assert.equal(switchedWaimao.visible, true, `waimao view should be visible after switching back: ${JSON.stringify(switchedWaimao)}`);
    assert.equal(switchedWto.visible, false, `wto view should be hidden after switching back: ${JSON.stringify(switchedWto)}`);
    const switchedActiveCount = await page.locator('.website-browser-tab.is-active').count();
    const switchedActiveText = (await page.locator('.website-browser-tab.is-active').innerText()).trim();
    assert.equal(switchedActiveCount, 1, 'switching back should leave exactly one active tab');
    assert.match(switchedActiveText, /网易外贸通/, `active tab should be waimao: ${switchedActiveText}`);
    pass('tabs switch back activates waimao view', {
      url: switchedWaimao.url,
      visible: switchedWaimao.visible,
      activeTab: switchedActiveText,
    });

    report.currentStep = 'tabs-close-second';
    await ensureWindowActive(app);
    const tabErrorBaseline = { page: pageErrors.length, console: consoleErrors.length };
    await page.locator('.website-browser-tab').nth(1).locator('.website-browser-tab-close').click();
    const closedTabState = await waitForNativeViews(app, views => {
      const waimao = views.find(view => view.url.startsWith('https://waimao.office.163.com'));
      return views.length === 1 && waimao?.visible === true;
    }, 30000);
    await page.waitForFunction(() => document.querySelectorAll('.website-browser-tab').length === 1);
    const closedWaimao = closedTabState.views.find(view => view.url.startsWith('https://waimao.office.163.com'));
    report.nativeAfterTabClose = closedTabState.snapshot;
    assert.equal(closedTabState.views.length, 1, `closing a tab should leave one view: ${JSON.stringify(closedTabState.views)}`);
    assert.ok(closedWaimao, `waimao view missing after closing the second tab: ${JSON.stringify(closedTabState.views)}`);
    assert.equal(closedWaimao.visible, true, `waimao view should remain visible after closing the second tab: ${JSON.stringify(closedWaimao)}`);
    const closedTabCount = await page.locator('.website-browser-tab').count();
    const closedActiveCount = await page.locator('.website-browser-tab.is-active').count();
    const closedActiveText = (await page.locator('.website-browser-tab.is-active').innerText()).trim();
    assert.equal(closedTabCount, 1, 'closing a tab should leave one tab item');
    assert.equal(closedActiveCount, 1, 'closing a tab should leave one active tab');
    assert.match(closedActiveText, /网易外贸通/, `remaining active tab should be waimao: ${closedActiveText}`);
    const closePageErrors = pageErrors.slice(tabErrorBaseline.page);
    const closeConsoleErrors = consoleErrors.slice(tabErrorBaseline.console);
    assert.deepEqual(closePageErrors, [], `page errors appeared while closing a tab: ${JSON.stringify(closePageErrors)}`);
    assert.deepEqual(closeConsoleErrors, [], `console errors appeared while closing a tab: ${JSON.stringify(closeConsoleErrors)}`);
    pass('tabs close second tab leaves one view', {
      remainingViews: closedTabState.views.length,
      activeTab: closedActiveText,
      pageErrors: closePageErrors,
      consoleErrors: closeConsoleErrors,
    });

    report.currentStep = 'tabs-persistence';
    const identityKey = `${base}|${identity.userId}`;
    const identityHash = createHash('sha256').update(identityKey).digest('hex');
    const tabsFile = path.join(profile, 'website-browser', identityHash, 'website-tabs.json');
    const persistedTabs = await waitForJsonFile(
      tabsFile,
      parsed => parsed && Array.isArray(parsed.tabs) && parsed.tabs.length === 1,
      8000,
    );
    report.tabsFile = tabsFile;
    assert.ok(existsSync(tabsFile), `website-tabs.json was not written: ${tabsFile}`);
    assert.ok(persistedTabs.parsed, `website-tabs.json was not valid JSON with one tab: ${persistedTabs.raw}`);
    assert.equal(persistedTabs.parsed.tabs.length, 1, `persisted tabs should be one: ${JSON.stringify(persistedTabs.parsed)}`);
    assert.equal(persistedTabs.parsed.tabs[0]?.siteId, 'waimao', `persisted tab should be waimao: ${JSON.stringify(persistedTabs.parsed)}`);
    pass('tabs persist one tab to website-tabs.json', {
      path: tabsFile,
      tabs: persistedTabs.parsed.tabs,
      activeTabId: persistedTabs.parsed.activeTabId,
    });

    await ensureWindowActive(app);
    const refreshedWaimao = await waitForWebsiteView(app, 10000);
    assert.ok(refreshedWaimao.view, `waimao view missing before bounds assertions: ${JSON.stringify(refreshedWaimao.snapshot)}`);
    loaded = refreshedWaimao;

    report.currentStep = 'bounds-wide';
    await ensureWindowActive(app);
    const wideRenderer = await rendererBounds(page);
    const wideDeltas = assertBoundsClose('wide bounds', wideRenderer, loaded.view.bounds);
    pass('renderer/native bounds before resize', { renderer: wideRenderer, native: loaded.view.bounds, deltas: wideDeltas });

    report.currentStep = 'contact-parser-open';
    await ensureWindowActive(app);
    const parserButton = page.getByRole('button', { name: '客户线索整理' });
    await parserButton.click();
    await page.locator('.contact-parser-panel:not([hidden])').waitFor();
    await page.waitForTimeout(500);
    const autoReadToast = page.locator('.contact-parser-toast.is-visible');
    await autoReadToast.waitFor({ timeout: 8000 });
    const autoReadToastText = (await autoReadToast.innerText()).trim();
    const autoReadTableCount = await page.locator('.contact-parser-table').count();
    const autoReadInputValue = await page.locator('.contact-parser-input').inputValue();
    const parserBox = await page.locator('.contact-parser-panel').boundingBox();
    assert.ok(parserBox && parserBox.width >= 350, `contact parser panel is too narrow: ${JSON.stringify(parserBox)}`);
    const parserOpenRenderer = await rendererBounds(page);
    const parserOpenNative = websiteView(await nativeSnapshot(app));
    assert.ok(parserOpenNative, 'waimao view disappeared when contact parser opened');
    assert.equal(parserOpenNative.visible, true, `waimao view is not visible beside contact parser: ${JSON.stringify(parserOpenNative)}`);
    assert.ok(
      parserOpenNative.bounds.width < loaded.view.bounds.width - 300,
      `waimao view did not yield width to contact parser: before=${loaded.view.bounds.width} after=${parserOpenNative.bounds.width}`,
    );
    const parserOpenDeltas = assertBoundsClose('contact parser open bounds', parserOpenRenderer, parserOpenNative.bounds);
    pass('contact parser opens beside external-browser action', {
      panel: parserBox,
      renderer: parserOpenRenderer,
      native: parserOpenNative.bounds,
      deltas: parserOpenDeltas,
    });

    report.currentStep = 'contact-parser-resize';
    await ensureWindowActive(app);
    const parserResizeStart = await page.locator('.contact-parser-panel').boundingBox();
    const resizerBox = await page.locator('.contact-parser-resizer').boundingBox();
    assert.ok(parserResizeStart && resizerBox, 'contact parser resize handles were not rendered');
    const resizePageErrorsBefore = pageErrors.length;
    const resizeConsoleErrors = [];
    const collectResizeConsoleError = message => {
      if (message.type() === 'error') resizeConsoleErrors.push(message.text());
    };
    page.on('console', collectResizeConsoleError);
    try {
      const dragStartX = resizerBox.x + resizerBox.width / 2;
      const dragY = resizerBox.y + Math.min(80, resizerBox.height / 2);
      await page.mouse.move(dragStartX, dragY);
      await page.mouse.down();
      await page.mouse.move(dragStartX - 120, dragY, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(500);

      const parserResizeEnd = await page.locator('.contact-parser-panel').boundingBox();
      assert.ok(parserResizeEnd, 'contact parser panel disappeared after resize');
      const rendererGrowth = parserResizeEnd.width - parserResizeStart.width;
      assert.ok(Math.abs(rendererGrowth - 120) <= 10, `panel width changed by ${rendererGrowth}px instead of about 120px`);

      const resizedNativeState = await waitForNativeViews(app, views => {
        const waimao = views.find(view => view.url.startsWith('https://waimao.office.163.com'));
        return waimao?.visible === true && Math.abs(waimao.bounds.width - (parserOpenNative.bounds.width - 120)) <= 3;
      }, 5000);
      const resizedNative = resizedNativeState.views.find(view => view.url.startsWith('https://waimao.office.163.com'));
      assert.ok(resizedNative, `waimao view missing after parser resize: ${JSON.stringify(resizedNativeState.views)}`);
      const nativeReduction = parserOpenNative.bounds.width - resizedNative.bounds.width;
      assert.ok(Math.abs(nativeReduction - rendererGrowth) <= 3, `native width changed by ${nativeReduction}px while renderer host changed by ${rendererGrowth}px`);

      const resizedRenderer = await rendererBounds(page);
      const resizedDeltas = assertBoundsClose('contact parser resized bounds', resizedRenderer, resizedNative.bounds);
      assert.equal(pageErrors.length, resizePageErrorsBefore, `page error during parser resize: ${pageErrors.slice(resizePageErrorsBefore).join(' | ')}`);
      assert.deepEqual(resizeConsoleErrors, [], `console error during parser resize: ${resizeConsoleErrors.join(' | ')}`);
      pass('contact parser resize updates renderer and native bounds', {
        rendererGrowth,
        nativeReduction,
        renderer: resizedRenderer,
        native: resizedNative.bounds,
        deltas: resizedDeltas,
        pageErrors: 0,
        consoleErrors: 0,
      });
    } finally {
      page.off('console', collectResizeConsoleError);
    }

    report.currentStep = 'contact-parser-auto-read';
    assert.equal(autoReadToastText, '当前页面没有识别到联系人', `unexpected auto-read toast: ${autoReadToastText}`);
    assert.equal(autoReadTableCount, 0, 'auto-read added parsed rows for an empty page');
    assert.equal(autoReadInputValue, '', 'auto-read cleared or changed the parser input');
    pass('contact parser auto-read leaves empty page untouched', {
      toast: autoReadToastText,
      parsedRows: autoReadTableCount,
      input: autoReadInputValue,
    });

    report.currentStep = 'contact-parser-read-again';
    await page.locator('.contact-parser-toast:not(.is-visible)').waitFor({ timeout: 8000 });
    const readPageErrorsBefore = pageErrors.length;
    const readConsoleErrors = [];
    const collectConsoleError = message => {
      if (message.type() === 'error') readConsoleErrors.push(message.text());
    };
    page.on('console', collectConsoleError);
    try {
      await page.getByRole('button', { name: '读取本页', exact: true }).click();
      await page.locator('.contact-parser-toast.is-visible').waitFor({ timeout: 8000 });
      const repeatedToastText = (await page.locator('.contact-parser-toast.is-visible').innerText()).trim();
      assert.equal(repeatedToastText, '当前页面没有识别到联系人', `unexpected read-again toast: ${repeatedToastText}`);
      assert.equal(await page.locator('.contact-parser-table').count(), 0, 'read-again added parsed rows for an empty page');
      assert.equal(await page.locator('.contact-parser-input').inputValue(), '', 'read-again changed the parser input');
      assert.equal(pageErrors.length, readPageErrorsBefore, `page error during read-again: ${pageErrors.slice(readPageErrorsBefore).join(' | ')}`);
      assert.deepEqual(readConsoleErrors, [], `console error during read-again: ${readConsoleErrors.join(' | ')}`);
      pass('contact parser read-again reports empty page without errors', {
        toast: repeatedToastText,
        parsedRows: 0,
        pageErrors: 0,
        consoleErrors: 0,
      });
    } finally {
      page.off('console', collectConsoleError);
    }

    report.currentStep = 'contact-parser-parse';
    await page.locator('input[placeholder="公司名"]').fill('宁波外贸');
    await page.locator('.contact-parser-input').fill('张伟\nhttps://www.acme.example/about\n销售经理\nzhang@example.com\n+86 138 0000 0000\n采购');
    await page.getByRole('button', { name: '解析', exact: true }).click();
    await page.locator('.contact-parser-table').waitFor();
    const parsedText = await page.locator('.contact-parser-table').innerText();
    assert.match(parsedText, /zhang@example\.com/);
    assert.match(parsedText, /\+86 138 0000 0000/);
    assert.doesNotMatch(parsedText, /acme\.example/);
    const parserShot = path.join(out, 'contact-parser.png');
    await page.screenshot({ path: parserShot });
    report.screenshots.contactParser = parserShot;
    pass('contact parser parses copied contact', { table: parsedText.slice(0, 300) });

    report.currentStep = 'contact-parser-import';
    await page.getByRole('button', { name: '导入线索', exact: true }).click();
    await page.waitForFunction(() => {
      const toast = document.querySelector('.contact-parser-toast.is-visible');
      return typeof toast?.textContent === 'string' && toast.textContent.includes('已导入 1 条');
    }, undefined, { timeout: 8000 });
    const parserToast = page.locator('.contact-parser-toast.is-visible');
    const importToast = await parserToast.innerText();
    assert.match(importToast, /已导入 1 条/);
    const importRequest = [...requests].reverse().find(request => request.path === '/api/crm/imports');
    assert.ok(importRequest, 'No /api/crm/imports request reached the synthetic center');
    const importBody = JSON.parse(importRequest.body);
    assert.equal(importBody.rows?.[0]?.companyName, '宁波外贸');
    assert.equal(importBody.rows?.[0]?.email, 'zhang@example.com');
    assert.equal(importBody.source, 'waimao');
    pass('contact parser imports into Prospector leads', { toast: importToast, rows: importBody.rows.length });

    report.currentStep = 'contact-parser-close';
    await ensureWindowActive(app);
    await page.getByRole('button', { name: '收起客户线索整理' }).click();
    await page.locator('.contact-parser-panel[hidden]').waitFor({ state: 'attached' });
    await page.waitForTimeout(500);
    const parserClosedRenderer = await rendererBounds(page);
    const parserClosedNative = websiteView(await nativeSnapshot(app));
    assert.ok(parserClosedNative, 'waimao view disappeared when contact parser closed');
    const parserClosedDeltas = assertBoundsClose('contact parser closed bounds', parserClosedRenderer, parserClosedNative.bounds);
    assert.ok(
      parserClosedNative.bounds.width > parserOpenNative.bounds.width + 300,
      `waimao view did not reclaim width after closing parser: open=${parserOpenNative.bounds.width} closed=${parserClosedNative.bounds.width}`,
    );
    pass('contact parser close restores browser width', {
      renderer: parserClosedRenderer,
      native: parserClosedNative.bounds,
      deltas: parserClosedDeltas,
    });

    report.currentStep = 'contact-parser-reopen';
    await parserButton.click();
    await page.locator('.contact-parser-panel:not([hidden])').waitFor();
    const persistedText = await page.locator('.contact-parser-table').innerText();
    assert.match(persistedText, /zhang@example\.com/);
    await page.getByRole('button', { name: '收起客户线索整理' }).click();
    await page.locator('.contact-parser-panel[hidden]').waitFor({ state: 'attached' });
    pass('contact parser keeps data while collapsed');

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
    await ensureWindowActive(app);
    const account = page.locator('.sidebar-account');
    await account.click();
    await page.locator('.ant-dropdown:not(.ant-dropdown-hidden)').waitFor();
    await page.waitForTimeout(300);
    await ensureWindowActive(app);
    let occluded = websiteView(await nativeSnapshot(app));
    assert.ok(occluded, 'waimao view disappeared while account menu opened');
    assert.equal(occluded.visible, false, `waimao view should hide under account menu: ${JSON.stringify(occluded)}`);
    pass('account menu hides native view', { visible: false });

    report.currentStep = 'account-menu-close';
    await ensureWindowActive(app);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await ensureWindowActive(app);
    let restored = websiteView(await nativeSnapshot(app));
    let closeMethod = 'Escape';
    if (!restored?.visible) {
      await account.click();
      closeMethod = 'account-button';
      await page.waitForTimeout(300);
      await ensureWindowActive(app);
      restored = websiteView(await nativeSnapshot(app));
    }
    assert.ok(restored, 'waimao view disappeared after closing account menu');
    assert.equal(restored.visible, true, `waimao view did not return: ${JSON.stringify(restored)}`);
    pass('closing account menu restores native view', { method: closeMethod });

    report.currentStep = 'resize-1040x660';
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1040, 660));
    await page.waitForTimeout(300);
    await ensureWindowActive(app);
    const narrowRenderer = await rendererBounds(page);
    const narrowNative = websiteView(await nativeSnapshot(app));
    assert.ok(narrowNative, 'waimao view missing after resize');
    assert.equal(narrowNative.visible, true);
    const narrowDeltas = assertBoundsClose('1040x660 bounds', narrowRenderer, narrowNative.bounds);
    pass('bounds after 1040x660 resize', { renderer: narrowRenderer, native: narrowNative.bounds, deltas: narrowDeltas });

    report.currentStep = 'leave-browser-page';
    await ensureWindowActive(app);
    await page.locator('.sidebar-team-subitem').filter({ hasText: '导航网站' }).click();
    await page.locator('.website-directory').waitFor();
    await page.waitForTimeout(250);
    assert.equal(await page.locator('.website-directory-card').count(), WEBSITE_CATALOG.length);
    const narrowDirectoryShot = path.join(out, 'leads-navigation-1040.png');
    await page.screenshot({ path: narrowDirectoryShot });
    report.screenshots.directoryNarrow = narrowDirectoryShot;
    pass('website directory remains complete at 1040x660');
    const afterLeave = await waitForNativeViews(app, views => {
      const waimao = views.find(view => view.url.startsWith('https://waimao.office.163.com'));
      return views.length === 1 && waimao?.visible === false;
    }, 8000);
    const retainedWaimao = afterLeave.views.find(view => view.url.startsWith('https://waimao.office.163.com'));
    report.nativeAfterLeave = afterLeave.snapshot;
    assert.equal(afterLeave.views.length, 1, `leaving the browser page should keep one hibernated view: ${JSON.stringify(afterLeave.views)}`);
    assert.ok(retainedWaimao, `waimao view should be retained after leaving the browser page: ${JSON.stringify(afterLeave.views)}`);
    assert.equal(retainedWaimao.visible, false, `waimao view should be hidden after leaving the browser page: ${JSON.stringify(retainedWaimao)}`);
    pass('leaving browser page keeps hidden WebContentsView', {
      retainedViews: afterLeave.views.length,
      visible: retainedWaimao.visible,
    });

    report.currentStep = 'candidate-to-customer';
    await ensureWindowActive(app);
    await page.evaluate(() => { window.location.hash = '#/leads/candidates'; });
    await page.getByText(candidate.companyName, { exact: true }).waitFor();
    const convertButton = page.getByRole('button', { name: '转客户', exact: true });
    assert.equal(await convertButton.isEnabled(), true, 'candidate convert button is disabled');
    await convertButton.evaluate(button => button.click());
    await page.waitForTimeout(500);
    report.candidateAction = {
      status: candidateStatus,
      customers: candidateCustomers,
      message: await page.locator('.ant-message-notice').innerText().catch(() => ''),
    };
    for (let attempt = 0; attempt < 50 && candidateStatus !== 'converted'; attempt += 1) await sleep(100);
    await page.waitForTimeout(300);
    assert.equal(candidateStatus, 'converted');
    assert.equal(candidateCustomers, 1);
    pass('candidate converts to one customer with the public email', {
      candidateId,
      contacts: candidate.emails.length,
      requestKeys: requests.filter(item => item.path === '/api/crm/leads').map(item => JSON.parse(item.body).idempotencyKey),
    });

    report.currentStep = 'candidate-first-send';
    await page.evaluate(() => { window.location.hash = '#/campaigns'; });
    await page.locator('section[aria-label="开发任务"] button').first().click();
    await page.getByText('创建任务', { exact: true }).click();
    await page.getByText('创建开发任务', { exact: true }).waitFor();
    await page.getByText('Candidate Buyer', { exact: false }).waitFor();
    await page.locator('.ant-table-row').filter({ hasText: 'Candidate Buyer' }).click();
    await page.getByText('下一步', { exact: true }).click();
    await page.getByText('发送模式', { exact: true }).last().waitFor();
    assert.equal(pageErrors.length, 0, pageErrors.join(' | '));
    pass('converted customer reaches first-send contact selection and mode setup', {
      selectedContact: candidate.emails[0],
    });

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
