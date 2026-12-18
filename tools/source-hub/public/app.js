const KIND_LABEL = {
  fiata: '名录抓取',
  freightnet: '主页抓取',
  csv: 'CSV 导入',
  login: '需登录',
  registry: '注册源',
  unsupported: '待适配',
};

const $ = selector => document.querySelector(selector);
const state = { sources: [], editing: null, view: 'sources', pool: { size: 50, offset: 0, cap: 1000, applied: '', total: 0, items: [], stats: {}, expanded: null, loading: false } };

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const fmtTime = iso => {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};
const fmtMs = ms => ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;

async function api(path, options) {
  const response = await fetch(path, options);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`);
  return payload;
}

function planText(source) {
  if (source.kind === 'login' || source.kind === 'unsupported') return '手动';
  if (!source.enabled) return '停用';
  const every = source.intervalHours >= 24 ? `${Math.round(source.intervalHours / 24)} 天` : `${source.intervalHours} 小时`;
  return `每 ${every}`;
}

function planCell(source) {
  const text = planText(source);
  const next = source.enabled && source.nextRunAt ? `<div class="note">下次 ${fmtTime(source.nextRunAt)}</div>` : '';
  const scope = source.kind === 'fiata'
    ? `<div class="note">${escapeHtml(source.countries || 'all')}${source.shardDays > 1 ? ` · 每 ${source.shardDays} 次轮一遍` : ''}</div>`
    : source.kind === 'freightnet'
    ? `<div class="note">每次 ${source.limitPerRun ?? 400} 家 · 已到 ${source.cursor ?? 0}</div>`
    : '';
  return text + next + scope;
}

function renderCenter(center) {
  const dot = $('#centerDot');
  const text = $('#centerText');
  if (!center) { dot.className = 'dot'; text.textContent = '检查中心库…'; return; }
  if (center.ok) {
    dot.className = 'dot ok';
    text.textContent = `${center.mode ? `${center.mode} · ` : ''}${center.host}/${center.database} · 公海 ${center.total} 家 · 有邮箱 ${center.withEmail}`;
  } else {
    dot.className = 'dot bad';
    text.textContent = `中心库不可用：${center.error}`;
  }
}

function renderSources() {
  const body = $('#sourceBody');
  body.innerHTML = state.sources.map(source => {
    const last = source.lastResult;
    const lastText = source.lastRunAt ? fmtTime(source.lastRunAt) : '未运行';
    const lastBadge = last && !last.ok ? '<span class="badge bad">失败</span>' : '';
    const retry = source.nextRetryAt ? `<div class="note">${source.consecutiveFailures ?? 1} 次失败 · ${fmtTime(source.nextRetryAt)} 重试</div>` : '';
    const running = source.running ? '<span class="badge info">运行中</span>' : '';
    const disabled = source.kind === 'login' || source.kind === 'unsupported';
    const runDisabled = disabled || source.running ? 'disabled' : '';
    const stateBadge = !source.enabled ? '<span class="badge">停用</span>'
      : source.kind === 'login' ? '<span class="badge warn">需登录</span>'
      : source.kind === 'unsupported' ? '<span class="badge warn">待适配</span>'
      : '<span class="badge on">启用</span>';
    return `
      <tr data-id="${escapeHtml(source.id)}">
        <td><input type="checkbox" data-role="toggle" ${source.enabled ? 'checked' : ''} /></td>
        <td>
          <div class="name">${escapeHtml(source.name)} ${stateBadge} ${running}</div>
          <div class="note">${escapeHtml(source.note ?? '')}</div>
        </td>
        <td><span class="badge">${KIND_LABEL[source.kind] ?? source.kind}</span></td>
        <td>${planCell(source)}</td>
        <td>${lastText} ${lastBadge}${retry}</td>
        <td class="w-num">${last && last.fetched ? last.fetched : '—'}</td>
        <td class="w-num">${last && last.withEmail ? last.withEmail : '—'}</td>
        <td>
          <div class="actions">
            <button class="btn mini" data-act="test" title="${disabled ? '只检测地址是否可访问' : '抓取解析但不写库'}" ${disabled || source.running ? 'disabled' : ''}>${disabled ? '检测' : '试跑'}</button>
            ${disabled ? '' : `<button class="btn mini primary" data-act="run" ${runDisabled}>立即拉取</button>`}
            <button class="btn mini ghost" data-act="edit">配置</button>
          </div>
        </td>
      </tr>`;
  }).join('');
  const active = state.sources.filter(source => source.enabled).length;
  $('#sourceSummary').textContent = `${state.sources.length} 个源 · ${active} 个启用`;
}

function renderRuns(runs) {
  $('#runSummary').textContent = runs.length ? `最近 ${runs.length} 次` : '暂无记录';
  $('#runList').innerHTML = runs.length ? runs.map(run => `
    <div class="run-row">
      <span>${fmtTime(run.startedAt)}</span>
      <span class="${run.ok ? 'ok' : 'bad'}">${run.ok ? '成功' : '失败'}${run.mode === 'test' ? ' · 试跑' : ''}</span>
      <span>${escapeHtml(run.sourceName ?? run.sourceId)} ${run.error ? `· ${escapeHtml(run.error)}` : ''}</span>
      <span class="w-num">${run.probe ? `连通 ${run.probe.status ?? '—'} · ${fmtMs(run.ms ?? 0)}` : `${run.fetched ?? 0} 家 / ${fmtMs(run.ms ?? 0)}`}</span>
    </div>`).join('') : '<div class="log-line">还没有拉取记录</div>';
}

function renderLog(lines) {
  $('#logList').innerHTML = lines.length
    ? lines.map(line => `<div class="log-line"><time>${new Date(line.at).toLocaleTimeString('zh-CN', { hour12: false })}</time>${escapeHtml(line.line)}</div>`).join('')
    : '<div class="log-line">等待操作…</div>';
}

async function refresh() {
  const snap = await api('/api/state');
  state.sources = snap.sources;
  renderCenter(snap.center);
  renderSources();
  renderLog(snap.log ?? []);
  const runs = await api('/api/runs?limit=20');
  renderRuns(runs.runs ?? []);
}

const poolSourceLabel = source => source === 'fiata' ? '企业名录' : source === 'directory' ? '导入名录' : '外贸公社';

function poolQuery(offset) {
  return new URLSearchParams({
    search: $('#poolSearch').value.trim(),
    country: $('#poolCountry').value.trim(),
    source: $('#poolSource').value,
    lane: $('#poolLane').value,
    hasEmail: $('#poolHasEmail').checked ? '1' : '',
    limit: String(state.pool.size),
    offset: String(offset),
  }).toString();
}

function poolRow(item) {
  const firstEmail = item.emails[0] ?? '';
  const more = item.emails.length > 1 ? ` +${item.emails.length - 1}` : '';
  const person = item.persons[0];
  const personMore = item.persons.length > 1 ? ` +${item.persons.length - 1}` : '';
  const open = state.pool.expanded === item.comId;
  return `
    <tr class="row" data-com="${escapeHtml(item.comId)}">
      <td><div class="ellipsis name">${escapeHtml(item.companyName)}</div></td>
      <td>${escapeHtml(item.country ?? '—')}</td>
      <td><span class="badge ${item.source === 'fiata' ? 'info' : ''}">${poolSourceLabel(item.source)}</span></td>
      <td class="ellipsis">${firstEmail ? escapeHtml(firstEmail) + more : '—'}</td>
      <td class="ellipsis">${item.website ? escapeHtml(item.website.replace(/^https?:\/\//, '')) : '—'}</td>
      <td class="ellipsis">${person ? escapeHtml(person.title ? `${person.name}（${person.title}）` : person.name) + personMore : '—'}</td>
      <td class="w-num">${item.duplicateCount > 0 ? item.duplicateCount : '—'}</td>
      <td>${fmtTime(item.lastSeenAt)}</td>
    </tr>
    ${open ? `<tr class="detail"><td colspan="8"><dl class="pool-detail">
      <dt>邮箱</dt><dd>${item.emails.length ? item.emails.map(escapeHtml).join('<br/>') : '—'}</dd>
      <dt>电话</dt><dd>${item.phones.length ? item.phones.map(escapeHtml).join('<br/>') : '—'}</dd>
      <dt>负责人</dt><dd>${item.persons.length ? item.persons.map(personItem => escapeHtml(`${personItem.name}${personItem.title ? `（${personItem.title}）` : ''}`)).join('；') : '—'}</dd>
      <dt>官网</dt><dd>${item.website ? escapeHtml(item.website) : '—'}</dd>
      <dt>地址</dt><dd>${item.address ? escapeHtml(item.address) : '—'}</dd>
      <dt>贸易</dt><dd>${item.shipments ? `${item.shipments} 票` : '—'}${item.lastTradeDate ? ` · 最近 ${escapeHtml(String(item.lastTradeDate).slice(0, 10))}` : ''}</dd>
    </dl></td></tr>` : ''}`;
}

function renderPool() {
  const stats = state.pool.stats ?? {};
  $('#poolStats').textContent = `公海 ${stats.total ?? 0} 家 · 有邮箱 ${stats.with_email ?? 0} · 有负责人 ${stats.with_person ?? 0} · 名录 ${stats.fiata ?? 0} / 外贸公社 ${stats.tradesparq ?? 0}`;
  $('#poolBody').innerHTML = state.pool.items.length
    ? state.pool.items.map(poolRow).join('')
    : '<tr><td colspan="8" class="muted">没有符合条件的线索</td></tr>';
  const shown = state.pool.items.length;
  const total = state.pool.total;
  $('#poolMoreText').textContent = state.pool.loading
    ? '正在加载…'
    : shown >= total ? `已全部加载 ${shown} 家`
    : shown >= state.pool.cap ? `已加载 ${shown} / ${total} 家，点击继续加载`
    : `已显示 ${shown} / ${total} 家，继续向下滚动加载`;
}

async function loadPool(options = {}) {
  if (state.pool.loading) return;
  if (options.reset) {
    state.pool.items = [];
    state.pool.expanded = null;
    state.pool.applied = poolQuery(0);
    state.pool.offset = 0;
  }
  if (!state.pool.applied) return;
  if (!options.reset && state.pool.items.length >= state.pool.total) return;
  if (!options.reset && !options.force && state.pool.items.length >= state.pool.cap) { renderPool(); return; }
  state.pool.loading = true;
  renderPool();
  try {
    const data = await api(`/api/pool?${state.pool.applied.replace(/offset=\d+/, `offset=${state.pool.offset}`)}`);
    state.pool.total = data.total;
    state.pool.stats = data.stats ?? {};
    state.pool.items = state.pool.items.concat(data.items ?? []);
    state.pool.offset += (data.items ?? []).length;
    if (!(data.items ?? []).length) state.pool.offset = state.pool.total;
  } finally {
    state.pool.loading = false;
    renderPool();
  }
}

async function act(id, action) {
  const row = document.querySelector(`#sourceBody tr[data-id="${CSS.escape(id)}"]`);
  const buttons = row ? [...row.querySelectorAll('button')] : [];
  if (action === 'edit') {
    openEditor(state.sources.find(source => source.id === id));
    return;
  }
  buttons.forEach(button => { button.disabled = true; });
  const label = action === 'test' ? '试跑中…' : '拉取中…';
  const clicked = row?.querySelector(`button[data-act="${action}"]`);
  const original = clicked?.textContent;
  if (clicked) clicked.textContent = label;
  const timer = setInterval(() => { void refresh().catch(() => {}); }, 2500);
  try {
    const result = await api('/api/run', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, mode: action === 'test' ? 'test' : 'run' }),
    });
    if (!result.ok) alert(`失败：${result.error ?? '未知错误'}`);
  } catch (error) {
    alert(error.message);
  } finally {
    clearInterval(timer);
    if (clicked && original) clicked.textContent = original;
    await refresh();
  }
}

function openEditor(source) {
  if (!source) return;
  state.editing = source.id;
  $('#editTitle').textContent = `配置 · ${source.name}`;
  $('#fName').value = source.name;
  $('#fInterval').value = source.intervalHours;
  $('#fCountries').value = source.countries ?? '';
  $('#fUrl').value = source.url ?? '';
  $('#editDialog').showModal();
}

async function saveEditor() {
  if (!state.editing) return;
  await api('/api/source', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: state.editing,
      patch: {
        name: $('#fName').value,
        intervalHours: Number($('#fInterval').value),
        countries: $('#fCountries').value,
        url: $('#fUrl').value,
      },
    }),
  });
  state.editing = null;
  await refresh();
}

$('#sourceBody').addEventListener('click', event => {
  const row = event.target.closest('tr[data-id]');
  if (!row) return;
  const button = event.target.closest('button[data-act]');
  if (button) void act(row.dataset.id, button.dataset.act);
});

$('#sourceBody').addEventListener('change', async event => {
  if (event.target.dataset.role !== 'toggle') return;
  const row = event.target.closest('tr[data-id]');
  await api('/api/source', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: row.dataset.id, patch: { enabled: event.target.checked } }),
  });
  await refresh();
});

$('#btnCenter').addEventListener('click', async () => {
  renderCenter(await api('/api/center-check', { method: 'POST' }));
});

$('#btnRunAll').addEventListener('click', async () => {
  $('#btnRunAll').disabled = true;
  const timer = setInterval(() => { void refresh().catch(() => {}); }, 2500);
  try { await api('/api/run-all', { method: 'POST' }); } catch (error) { alert(error.message); }
  finally { clearInterval(timer); $('#btnRunAll').disabled = false; await refresh(); }
});

$('#editForm').addEventListener('submit', event => {
  if (event.submitter?.value !== 'save') return;
  event.preventDefault();
  void saveEditor().then(() => $('#editDialog').close()).catch(error => alert(error.message));
});

document.querySelector('.tabs').addEventListener('click', event => {
  const tab = event.target.closest('button[data-view]');
  if (!tab) return;
  state.view = tab.dataset.view;
  document.querySelectorAll('.tab').forEach(item => item.classList.toggle('on', item === tab));
  $('#viewSources').hidden = state.view !== 'sources';
  $('#viewLogs').hidden = state.view !== 'sources';
  $('#viewPool').hidden = state.view !== 'pool';
  if (state.view === 'pool') void loadPool({ reset: true });
});

$('#poolQuery').addEventListener('click', () => void loadPool({ reset: true }));
$('#poolReload').addEventListener('click', () => void loadPool({ reset: true }));
$('#poolExport').addEventListener('click', async () => {
  const button = $('#poolExport');
  button.disabled = true;
  try {
    const result = await api('/api/export', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        search: $('#poolSearch').value.trim(),
        country: $('#poolCountry').value.trim(),
        source: $('#poolSource').value,
        lane: $('#poolLane').value,
        hasEmail: $('#poolHasEmail').checked,
      }),
    });
    alert(`已导出 ${result.kept} 条\n${result.out}`);
  } catch (error) {
    alert(error.message);
  } finally {
    button.disabled = false;
  }
});
$('#poolSearch').addEventListener('keydown', event => { if (event.key === 'Enter') void loadPool({ reset: true }); });
$('#poolCountry').addEventListener('keydown', event => { if (event.key === 'Enter') void loadPool({ reset: true }); });
function nearPoolBottom() {
  return window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 420;
}
window.addEventListener('scroll', () => {
  if (state.view === 'pool' && nearPoolBottom()) void loadPool();
}, { passive: true });
setInterval(() => {
  if (state.view === 'pool' && state.pool.items.length && nearPoolBottom()) void loadPool();
}, 1200);
$('#poolBody').addEventListener('click', event => {
  const row = event.target.closest('tr[data-com]');
  if (!row) return;
  state.pool.expanded = state.pool.expanded === row.dataset.com ? null : row.dataset.com;
  renderPool();
});

$('#poolMore').addEventListener('click', () => {
  if (state.pool.items.length >= state.pool.cap) {
    state.pool.cap = state.pool.items.length + 500;
    void loadPool({ force: true });
  }
});

await refresh();
setInterval(() => { void refresh().catch(() => {}); }, 8000);
