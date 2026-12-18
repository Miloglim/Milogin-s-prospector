const SOURCE_LABELS = { fiata: 'FIATA', freightnet: 'Freightnet', tradesparq: '外贸公社', external: '外部采集' };
const LANE_LABELS = { eu: '欧地', latam: '拉美', sea: '东南亚', mir: '中印红', bsi: '黑以', af: '非洲', na: '美加', '': '未分类' };
const LANE_PRIORITY = { eu: 1, latam: 1, sea: 2, mir: 2, bsi: 2, af: 3, na: 4, '': 0 };

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const pct = (value, total) => (total ? Math.round((value / total) * 100) : 0);
const fmtBytes = (bytes) => (bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`);
const shortTime = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(11, 19);
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

function kpi(label, value, sub) {
  const box = el('div', 'kpi');
  box.append(el('div', 'label', label), el('div', 'value', String(value)));
  if (sub) box.append(el('div', 'sub', sub));
  return box;
}

function bars(container, rows, { label, weight, total, showPct = true }) {
  container.replaceChildren();
  if (!rows.length) { container.append(el('div', 'empty', '暂无数据')); return; }
  for (const row of rows) {
    const line = el('div', 'bar');
    line.append(el('div', 'name', label(row)));
    const track = el('div', 'track');
    const fill = el('div', `fill${weight ? ` p${weight(row)}` : ''}`);
    fill.style.width = `${Math.max(1, pct(row.n, total))}%`;
    track.append(fill);
    line.append(track, el('div', 'num', showPct ? `${row.n.toLocaleString()} · ${pct(row.n, total)}%` : row.n.toLocaleString()));
    container.append(line);
  }
}

function drawDaily(svg, rows) {
  svg.replaceChildren();
  const days = [];
  for (let i = 13; i >= 0; i -= 1) {
    const date = new Date();
    date.setDate(date.getDate() - i);
    const key = date.toISOString().slice(0, 10);
    days.push({ key, n: rows.find(row => row.day === key)?.n ?? 0 });
  }
  const max = Math.max(1, ...days.map(day => day.n));
  const width = 560;
  const slot = width / days.length;
  const barW = Math.max(6, slot - 8);
  days.forEach((day, index) => {
    // Square-root scale: one import day of 651 would otherwise flatten every
    // normal day into an invisible sliver.
    const height = Math.round(Math.sqrt(day.n / max) * 84);
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', String(index * slot + 4));
    rect.setAttribute('y', String(96 - height));
    rect.setAttribute('width', String(barW));
    rect.setAttribute('height', String(height));
    rect.setAttribute('rx', '2');
    rect.setAttribute('fill', day.n ? '#16324f' : '#e9edf1');
    svg.append(rect);
    if (day.n) {
      const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      text.setAttribute('x', String(index * slot + slot / 2));
      text.setAttribute('y', String(92 - height));
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('font-size', '9');
      text.setAttribute('fill', '#6b7280');
      text.textContent = String(day.n);
      svg.append(text);
    }
    if (index % 2 === 0) {
      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('x', String(index * slot + slot / 2));
      label.setAttribute('y', '112');
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('font-size', '9');
      label.setAttribute('fill', '#9aa3ad');
      label.textContent = day.key.slice(5);
      svg.append(label);
    }
  });
}

function renderOutputs(rows) {
  const body = document.querySelector('#outputs tbody');
  body.replaceChildren();
  if (!rows.length) { body.append(el('tr')).append(el('td', 'empty', '暂无产物')); return; }
  for (const row of rows) {
    const tr = el('tr');
    tr.append(el('td', '', row.day));
    tr.append(el('td', '', row.pipeline === 'lead-hunt' ? 'Apify（已停用）' : 'FIATA 流水线'));
    tr.append(el('td', 'num', String(row.files)));
    tr.append(el('td', 'num', String(row.xlsx)));
    tr.append(el('td', 'num', fmtBytes(row.bytes)));
    body.append(tr);
  }
}

function renderRuns(rows) {
  const body = document.querySelector('#runs tbody');
  body.replaceChildren();
  if (!rows.length) { body.append(el('tr')).append(el('td', 'empty', '暂无运行记录')); return; }
  const sorted = [...rows].sort((a, b) => new Date(b.at ?? b.startedAt ?? 0) - new Date(a.at ?? a.startedAt ?? 0));
  for (const run of sorted.slice(0, 10)) {
    const tr = el('tr');
    tr.append(el('td', '', shortTime(run.at ?? run.startedAt)));
    tr.append(el('td', '', run.sourceName ?? run.sourceId ?? '—'));
    const status = el('td');
    status.append(el('span', `tag ${run.ok ? 'ok' : 'bad'}`, run.ok ? '成功' : '失败'));
    tr.append(status);
    tr.append(el('td', 'num', String(run.fetched ?? 0)));
    tr.append(el('td', 'num', String(run.written ?? 0)));
    tr.append(el('td', 'num', run.ms ? `${Math.round(run.ms / 1000)}s` : '—'));
    body.append(tr);
  }
}

async function load() {
  const [data, runs] = await Promise.all([
    fetch('/api/monitor').then(response => response.json()),
    fetch('/api/runs?limit=12').then(response => response.json()).catch(() => ({ runs: [] })),
  ]);
  const total = data.totals.total;
  document.querySelector('#stamp').textContent = `更新于 ${shortTime(data.generatedAt)}`;

  const kpis = document.querySelector('#kpis');
  kpis.replaceChildren(
    kpi('线索总数', total.toLocaleString(), `${data.totals.countries} 个国家`),
    kpi('今日新增', data.totals.today, data.totals.today ? '今日有采集' : '今日尚未采集'),
    kpi('邮箱覆盖', `${pct(data.totals.with_email, total)}%`, `${data.totals.with_email.toLocaleString()} 条有邮箱`),
    kpi('待确认', data.totals.needs_review, '地址国家冲突'),
    kpi('候选库待处理', data.candidates?.pending ?? 0, `累计转入 ${data.candidates?.converted ?? 0}`),
  );

  bars(document.querySelector('#sources'), data.bySource, {
    label: row => SOURCE_LABELS[row.source] ?? row.source, total, showPct: true,
  });
  bars(document.querySelector('#lanes'), data.byLane, {
    label: row => LANE_LABELS[row.lane] ?? row.lane,
    weight: row => LANE_PRIORITY[row.lane] ?? 0,
    total, showPct: true,
  });
  bars(document.querySelector('#countries'), data.topCountries.slice(0, 12), {
    label: row => row.country, total, showPct: false,
  });
  drawDaily(document.querySelector('#daily'), data.daily);
  renderOutputs(data.outputs ?? []);
  renderRuns(runs.runs ?? []);

  const withLane = pct(data.totals.with_lane, total);
  document.querySelector('#foot').textContent =
    `航线已归类 ${withLane}% · 有负责人 ${data.totals.with_person.toLocaleString()} 条 · 每 60 秒刷新`;
}

load().catch(error => {
  document.querySelector('#stamp').textContent = `读取失败：${error.message}`;
});
setInterval(() => { load().catch(() => {}); }, 60000);
