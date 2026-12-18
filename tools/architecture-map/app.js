(function () {
  "use strict";

  const data = window.ARCHITECTURE_DATA;
  if (!data) throw new Error("architecture-data.js 未加载");

  const NODE_WIDTH = 176;
  const NODE_HEIGHT = 78;
  const STAGE_WIDTH = 1420;
  const STAGE_HEIGHT = 820;
  const SUPPORTS_CSS_ZOOM = "zoom" in document.documentElement.style;
  const MIN_ZOOM = 0.35;
  const MAX_ZOOM = 1.6;
  const SIGNATURE_KEY = "prospector.architecture.signature.v1";
  const STATUS_LABELS = { all: "全部", closed: "已闭路", conditional: "条件闭环", gap: "未闭路", retired: "已退役" };
  const STATUS_ORDER = ["all", "closed", "conditional", "gap", "retired"];

  const state = {
    flow: "all",
    status: "all",
    query: "",
    selectedNode: null,
    zoom: 1,
    pan: { x: 0, y: 0 },
    scan: null,
    sourceMode: "static",
    eventSource: null,
    lastPointer: null,
    dragging: false,
    syncBusy: false,
    viewAdjusted: false
  };

  const nodesById = new Map(data.nodes.map((node) => [node.id, node]));
  const layersById = new Map(data.layers.map((layer) => [layer.id, layer]));
  const flowLabels = new Map(data.flows.map((flow) => [flow.id, flow.label]));

  const els = {
    flowNav: document.getElementById("flow-nav"),
    flowSummary: document.getElementById("flow-summary"),
    metrics: document.getElementById("metrics"),
    statusFilter: document.getElementById("status-filter"),
    visibleCount: document.getElementById("visible-count"),
    graphWrap: document.getElementById("graph-wrap"),
    graphStage: document.getElementById("graph-stage"),
    graphEdges: document.getElementById("graph-edges"),
    graphNodes: document.getElementById("graph-nodes"),
    graphEmpty: document.getElementById("graph-empty"),
    inspector: document.getElementById("inspector"),
    boundaries: document.getElementById("boundaries"),
    boundaryList: document.getElementById("boundary-list"),
    gapCount: document.getElementById("gap-count"),
    syncPill: document.getElementById("sync-pill"),
    syncLabel: document.getElementById("sync-label"),
    railLiveDot: document.getElementById("rail-live-dot"),
    railSyncText: document.getElementById("rail-sync-text"),
    refreshButton: document.getElementById("refresh-button"),
    search: document.getElementById("node-search"),
    zoomIn: document.getElementById("zoom-in"),
    zoomOut: document.getElementById("zoom-out"),
    fitView: document.getElementById("fit-view"),
    titleNote: document.getElementById("title-note"),
    footerSource: document.getElementById("footer-source")
  };

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function layerLabel(node) {
    return layersById.get(node.layer)?.label || node.layer;
  }

  function statusLabel(status) {
    return data.meta.legend[status] || STATUS_LABELS[status] || status;
  }

  function nodeInFlow(node, flow) {
    if (flow === "all") return true;
    return (data.flowNodes[flow] || []).includes(node.id);
  }

  function visibleNodes() {
    return data.nodes.filter((node) => {
      if (!nodeInFlow(node, state.flow)) return false;
      if (state.status !== "all" && node.status !== state.status) return false;
      return true;
    });
  }

  function visibleNodeIds() {
    return new Set(visibleNodes().map((node) => node.id));
  }

  function visibleEdges(ids) {
    return data.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
  }

  function flowSummary(flowId) {
    if (flowId === "all") {
      return {
        label: "全景",
        status: data.gaps.some((gap) => gap.severity === "high") ? "conditional" : "closed",
        title: "从界面到本地、中心与外部依赖",
        detail: "先看数据真源和外部出口，再看每条业务链是否有回执、重试和错误反馈。",
        caution: "图上的“已闭路”指当前源码存在完整请求/结果和失败表达；不等同于已完成生产验收。"
      };
    }
    return data.flowsSummary.find((summary) => summary.id === flowId) || null;
  }

  function renderNav() {
    const all = [{ id: "all", label: "全景", hint: "所有节点与边界" }, ...data.flows];
    els.flowNav.innerHTML = all.map((flow, index) => `
      <button class="flow-button" type="button" data-flow="${escapeHtml(flow.id)}" aria-current="${state.flow === flow.id}">
        <span class="flow-index">${flow.id === "all" ? "00" : String(index).padStart(2, "0")}</span>
        <span class="flow-copy">
          <strong>${escapeHtml(flow.label)}</strong>
          <span>${escapeHtml(flow.hint || "")}</span>
        </span>
      </button>
    `).join("");

    els.flowNav.querySelectorAll("[data-flow]").forEach((button) => {
      button.addEventListener("click", () => setFlow(button.dataset.flow));
    });
  }

  function renderStatusFilter() {
    const counts = { all: data.nodes.length };
    data.nodes.forEach((node) => {
      counts[node.status] = (counts[node.status] || 0) + 1;
    });
    els.statusFilter.innerHTML = STATUS_ORDER.map((status) => `
      <button class="segment-button" type="button" data-status="${status}" aria-pressed="${state.status === status}">
        ${status === "gap" ? "未闭路节点" : STATUS_LABELS[status]}${status === "all" ? "" : ` ${counts[status] || 0}`}
      </button>
    `).join("");

    els.statusFilter.querySelectorAll("[data-status]").forEach((button) => {
      button.addEventListener("click", () => {
        state.status = button.dataset.status;
        renderStatusFilter();
        renderAllGraph();
      });
    });
  }

  function renderMetrics() {
    const closed = data.nodes.filter((node) => node.status === "closed").length;
    const conditional = data.nodes.filter((node) => node.status === "conditional").length;
    const inventory = state.scan?.inventory;
    const interfaces = inventory
      ? `${inventory.ipcChannels || 0} IPC · ${inventory.httpRoutes || 0} HTTP`
      : `${data.edges.length} 条关系`;
    const interfaceSub = inventory
      ? `${inventory.sourceFiles || 0} 个源文件，${inventory.sourceLines || 0} 行`
      : "启动本地服务后读取源码清单";

    els.metrics.innerHTML = `
      <div class="metric">
        <div class="metric-label"><span>核心节点</span></div>
        <div class="metric-value">${data.nodes.length}<span class="metric-unit">个</span></div>
        <span class="metric-sub">${data.layers.length} 个层次</span>
      </div>
      <div class="metric">
        <div class="metric-label"><span>关系连线</span></div>
        <div class="metric-value">${data.edges.length}<span class="metric-unit">条</span></div>
        <span class="metric-sub">${closed} 个节点已闭路 · ${conditional} 个条件闭环</span>
      </div>
      <div class="metric">
        <div class="metric-label"><span>接口证据</span></div>
        <div class="metric-value" style="font-size: 15px">${escapeHtml(interfaces)}</div>
        <span class="metric-sub">${escapeHtml(interfaceSub)}</span>
      </div>
      <div class="metric">
        <div class="metric-label"><span>未闭路与边界</span></div>
        <div class="metric-value">${data.gaps.length}<span class="metric-unit">项</span></div>
        <span class="metric-sub">其中 ${data.gaps.filter((gap) => gap.severity === "high").length} 项需要优先确认</span>
      </div>
    `;
  }

  function renderFlowSummary() {
    els.flowSummary.innerHTML = data.flowsSummary.map((summary) => `
      <article class="flow-card" data-summary-flow="${escapeHtml(summary.id)}" aria-current="${state.flow === summary.id}" tabindex="0" role="button">
        <div class="flow-card-top">
          <span class="flow-card-title">${escapeHtml(summary.label)}</span>
          <span class="flow-card-state ${escapeHtml(summary.status)}">${escapeHtml(statusLabel(summary.status))}</span>
        </div>
        <div class="flow-card-copy">${escapeHtml(summary.title)} · ${escapeHtml(summary.detail)}</div>
      </article>
    `).join("");

    els.flowSummary.querySelectorAll("[data-summary-flow]").forEach((card) => {
      const open = () => setFlow(card.dataset.summaryFlow);
      card.addEventListener("click", open);
      card.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      });
    });
  }

  function renderGaps() {
    const severityWeight = { high: 0, medium: 1, low: 2 };
    const gaps = [...data.gaps].sort((left, right) => severityWeight[left.severity] - severityWeight[right.severity]);
    els.gapCount.textContent = `${gaps.length} 项`;
    els.boundaryList.innerHTML = gaps.map((gap) => `
      <article class="boundary-row">
        <div class="boundary-severity ${escapeHtml(gap.severity)}">${gap.severity === "high" ? "优先" : gap.severity === "medium" ? "留意" : "边界"}</div>
        <div class="boundary-main">
          <strong>${escapeHtml(gap.title)}</strong>
          <span>${escapeHtml(gap.summary)}</span>
        </div>
        <div class="boundary-impact">${escapeHtml(gap.impact)}</div>
        <div class="boundary-next"><strong>下一步</strong>${escapeHtml(gap.next)}</div>
      </article>
    `).join("");
  }

  function setFlow(flow) {
    if (!flow || (flow !== "all" && !flowLabels.has(flow))) return;
    state.flow = flow;
    if (state.selectedNode && !nodeInFlow(nodesById.get(state.selectedNode), flow)) state.selectedNode = null;
    renderNav();
    renderFlowSummary();
    renderAllGraph();
    const summary = flowSummary(flow);
    els.titleNote.textContent = summary
      ? `${summary.title}。${flow === "all" ? "看清楚请求、回执和失败边界。" : summary.detail}`
      : data.meta.subtitle;
  }

  function graphTransform() {
    if (SUPPORTS_CSS_ZOOM) {
      // CSS zoom re-lays out text and lines at the target scale, avoiding blur from scaling a cached raster layer.
      els.graphStage.style.zoom = String(state.zoom);
      els.graphStage.style.transform = `translate(${state.pan.x / state.zoom}px, ${state.pan.y / state.zoom}px)`;
      return;
    }
    els.graphStage.style.zoom = "";
    els.graphStage.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px) scale(${state.zoom})`;
  }

  function fitView() {
    const rect = els.graphWrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nextZoom = Math.min((rect.width - 32) / STAGE_WIDTH, (rect.height - 32) / STAGE_HEIGHT, 1.15);
    state.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
    state.pan.x = (rect.width - STAGE_WIDTH * state.zoom) / 2;
    state.pan.y = (rect.height - STAGE_HEIGHT * state.zoom) / 2;
    state.viewAdjusted = false;
    graphTransform();
  }

  function zoomBy(delta, origin) {
    const rect = els.graphWrap.getBoundingClientRect();
    const point = origin || { x: rect.width / 2, y: rect.height / 2 };
    const stageX = (point.x - state.pan.x) / state.zoom;
    const stageY = (point.y - state.pan.y) / state.zoom;
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, state.zoom * delta));
    state.pan.x = point.x - stageX * nextZoom;
    state.pan.y = point.y - stageY * nextZoom;
    state.zoom = nextZoom;
    state.viewAdjusted = true;
    graphTransform();
  }

  function edgeAnchor(from, to) {
    const fx = from.x + NODE_WIDTH / 2;
    const fy = from.y + NODE_HEIGHT / 2;
    const tx = to.x + NODE_WIDTH / 2;
    const ty = to.y + NODE_HEIGHT / 2;
    const dx = tx - fx;
    const dy = ty - fy;
    if (Math.abs(dx) >= Math.abs(dy)) {
      const right = dx >= 0;
      return {
        x1: right ? from.x + NODE_WIDTH : from.x,
        y1: fy,
        x2: right ? to.x : to.x + NODE_WIDTH,
        y2: ty,
        horizontal: true
      };
    }
    const down = dy >= 0;
    return {
      x1: fx,
      y1: down ? from.y + NODE_HEIGHT : from.y,
      x2: tx,
      y2: down ? to.y : to.y + NODE_HEIGHT,
      horizontal: false
    };
  }

  function edgePath(edge) {
    const from = nodesById.get(edge.from);
    const to = nodesById.get(edge.to);
    if (!from || !to) return null;
    const anchor = edgeAnchor(from, to);
    let c1x;
    let c1y;
    let c2x;
    let c2y;
    if (anchor.horizontal) {
      const bend = Math.max(36, Math.abs(anchor.x2 - anchor.x1) * 0.42);
      c1x = anchor.x1 + (anchor.x2 >= anchor.x1 ? bend : -bend);
      c1y = anchor.y1;
      c2x = anchor.x2 + (anchor.x2 >= anchor.x1 ? -bend : bend);
      c2y = anchor.y2;
    } else {
      const bend = Math.max(34, Math.abs(anchor.y2 - anchor.y1) * 0.42);
      c1x = anchor.x1;
      c1y = anchor.y1 + (anchor.y2 >= anchor.y1 ? bend : -bend);
      c2x = anchor.x2;
      c2y = anchor.y2 + (anchor.y2 >= anchor.y1 ? -bend : bend);
    }
    return {
      d: `M ${anchor.x1} ${anchor.y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${anchor.x2} ${anchor.y2}`,
      midX: (anchor.x1 + anchor.x2) / 2,
      midY: (anchor.y1 + anchor.y2) / 2
    };
  }

  function renderEdges(ids) {
    const edges = visibleEdges(ids);
    const selected = state.selectedNode;
    const connected = new Set();
    if (selected) {
      edges.forEach((edge) => {
        if (edge.from === selected || edge.to === selected) connected.add(edge.id);
      });
    }

    const defs = `
      <defs>
        <marker id="edge-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#9aa3ad"></path>
        </marker>
        <marker id="edge-arrow-focus" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#0f766e"></path>
        </marker>
      </defs>
    `;

    const paths = edges.map((edge) => {
      const path = edgePath(edge);
      if (!path) return "";
      const isConnected = connected.has(edge.id);
      const classes = ["edge-path", `is-${edge.status}`, isConnected ? "is-connected" : "", selected && !isConnected ? "is-dimmed" : ""].filter(Boolean).join(" ");
      const from = nodesById.get(edge.from);
      const to = nodesById.get(edge.to);
      const marker = isConnected ? "url(#edge-arrow-focus)" : "url(#edge-arrow)";
      return `
        <path class="${classes}" d="${path.d}" marker-end="${marker}">
          <title>${escapeHtml(from.label)} → ${escapeHtml(to.label)}：${escapeHtml(edge.label)}</title>
        </path>
      `;
    }).join("");

    const labels = selected ? edges.filter((edge) => connected.has(edge.id)).map((edge) => {
      const path = edgePath(edge);
      if (!path) return "";
      return `
        <g class="edge-label-wrap is-visible" aria-hidden="true">
          <foreignObject x="${path.midX - 58}" y="${path.midY - 12}" width="116" height="24">
            <div xmlns="http://www.w3.org/1999/xhtml" class="edge-label">${escapeHtml(edge.label)}</div>
          </foreignObject>
        </g>
      `;
    }).join("") : "";

    els.graphEdges.innerHTML = `${defs}${paths}${labels}`;
  }

  function isSearchHit(node) {
    if (!state.query) return false;
    const haystack = [node.label, node.short, node.summary, node.detail, ...(node.facts || []), ...(node.sourcePaths || [])].join(" ").toLowerCase();
    return haystack.includes(state.query.toLowerCase());
  }

  function renderNodes(ids) {
    const selected = state.selectedNode;
    const nodes = [...ids].map((id) => nodesById.get(id)).filter(Boolean);
    const adjacent = new Set();
    if (selected) {
      data.edges.forEach((edge) => {
        if (edge.from === selected) adjacent.add(edge.to);
        if (edge.to === selected) adjacent.add(edge.from);
      });
    }

    els.graphNodes.innerHTML = nodes.map((node) => {
      const searchHit = isSearchHit(node);
      const dimmed = !!selected && selected !== node.id && !adjacent.has(node.id);
      const classes = ["arch-node", selected === node.id ? "is-selected" : "", dimmed ? "is-dimmed" : "", searchHit ? "is-search-hit" : ""].filter(Boolean).join(" ");
      const inFlow = state.flow === "all" ? "全景" : flowLabels.get(state.flow);
      return `
        <button class="${classes}" type="button" data-node="${escapeHtml(node.id)}" data-layer="${escapeHtml(node.layer)}" style="left:${node.x}px;top:${node.y}px" aria-label="${escapeHtml(node.label)}，${escapeHtml(statusLabel(node.status))}">
          <span class="node-topline">
            <span class="node-title">${escapeHtml(node.label)}</span>
            <span class="status-mark ${escapeHtml(node.status)}">${escapeHtml(statusLabel(node.status))}</span>
          </span>
          <span class="node-summary">${escapeHtml(node.summary)}</span>
          <span class="node-meta"><span>${escapeHtml(layerLabel(node))}</span><span class="node-meta-dot"></span><span>${escapeHtml(inFlow)}</span></span>
        </button>
      `;
    }).join("");

    els.graphNodes.querySelectorAll("[data-node]").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        selectNode(button.dataset.node);
      });
    });

    els.graphEmpty.hidden = nodes.length > 0;
  }

  function syncVisibleCount(ids) {
    const total = state.flow === "all" ? data.nodes.length : (data.flowNodes[state.flow] || []).length;
    const hits = state.query ? data.nodes.filter((node) => ids.has(node.id) && isSearchHit(node)).length : null;
    els.visibleCount.textContent = hits === null
      ? `${ids.size} / ${total} 个节点`
      : `${ids.size} 个节点 · ${hits} 个搜索命中`;
  }

  function renderAllGraph() {
    const ids = visibleNodeIds();
    renderEdges(ids);
    renderNodes(ids);
    syncVisibleCount(ids);
    if (state.selectedNode) renderInspector(state.selectedNode);
  }

  function selectNode(id) {
    if (!nodesById.has(id)) return;
    state.selectedNode = state.selectedNode === id ? null : id;
    renderAllGraph();
    if (state.selectedNode) {
      const node = nodesById.get(id);
      if (!nodeInFlow(node, state.flow)) setFlow("all");
    }
  }

  function connectedEdges(nodeId) {
    return data.edges.filter((edge) => edge.from === nodeId || edge.to === nodeId);
  }

  function sourcePathStatus(path) {
    const entry = state.scan?.sourcePaths?.[path];
    if (!entry) return null;
    return entry.exists;
  }

  function renderInspector(nodeId) {
    const node = nodesById.get(nodeId);
    if (!node) return;
    const links = connectedEdges(nodeId);
    const relatedFlows = data.flows.filter((flow) => (data.flowNodes[flow.id] || []).includes(nodeId));
    const sourceItems = (node.sourcePaths || []).map((path) => {
      const exists = sourcePathStatus(path);
      return `
        <li>
          <button class="source-path" type="button" data-copy-path="${escapeHtml(path)}" title="复制路径">
            <span class="source-check ${exists === false ? "is-missing" : ""}">${exists === false ? "!" : "✓"}</span>
            <span class="source-copy">${escapeHtml(path)}</span>
          </button>
        </li>
      `;
    }).join("");
    const linkItems = links.length ? links.map((edge) => {
      const outgoing = edge.from === nodeId;
      const otherId = outgoing ? edge.to : edge.from;
      const other = nodesById.get(otherId);
      return `<li><span class="link-direction">${outgoing ? "→" : "←"}</span>${escapeHtml(edge.label)} · ${escapeHtml(other?.label || otherId)}</li>`;
    }).join("") : "<li>当前视图没有上下游连线</li>";

    els.inspector.innerHTML = `
      <div class="panel-heading">
        <div>
          <h2>节点详情</h2>
          <p>${escapeHtml(layerLabel(node))}</p>
        </div>
      </div>
      <div class="inspector-body">
        <div class="inspector-title-row">
          <div>
            <div class="inspector-title">${escapeHtml(node.label)}</div>
            <div class="inspector-layer">${escapeHtml(node.short || node.id)} · ${relatedFlows.length ? relatedFlows.map((flow) => escapeHtml(flow.label)).join(" / ") : "跨链路"}</div>
          </div>
          <span class="status-chip ${escapeHtml(node.status)}">${escapeHtml(statusLabel(node.status))}</span>
        </div>
        <p class="inspector-summary">${escapeHtml(node.summary)}</p>
        <p class="inspector-detail">${escapeHtml(node.detail)}</p>
        ${node.gap ? `<div class="detail-section"><div class="detail-label">当前缺口</div><div class="boundary-impact" style="padding:0;border:0;color:var(--danger)">${escapeHtml(node.gap)}</div></div>` : ""}
        <div class="detail-section">
          <div class="detail-label">关键事实</div>
          <ul class="fact-list">${(node.facts || []).map((fact) => `<li>${escapeHtml(fact)}</li>`).join("")}</ul>
        </div>
        <div class="detail-section">
          <div class="detail-label">上下游</div>
          <ul class="link-list">${linkItems}</ul>
        </div>
        <div class="detail-section">
          <div class="detail-label">真实源码位置 <span>${state.scan ? "已扫描" : "静态快照"}</span></div>
          <ul class="source-list">${sourceItems || "<li>暂无源码路径</li>"}</ul>
        </div>
      </div>
    `;

    els.inspector.querySelectorAll("[data-copy-path]").forEach((button) => {
      button.addEventListener("click", async () => {
        const path = button.dataset.copyPath;
        try {
          await navigator.clipboard.writeText(path);
          const copy = button.querySelector(".source-copy");
          const old = copy.textContent;
          copy.textContent = "已复制 · " + old;
          setTimeout(() => { copy.textContent = old; }, 1200);
        } catch (_error) {
          // Clipboard may be unavailable in a plain file view; the visible path stays selectable.
        }
      });
    });
  }

  function setSyncStatus(kind, label, detail) {
    els.syncPill.classList.toggle("is-live", kind === "live");
    els.syncPill.classList.toggle("is-error", kind === "error");
    els.railLiveDot.classList.toggle("is-live", kind === "live");
    els.railLiveDot.classList.toggle("is-error", kind === "error");
    els.syncLabel.textContent = label;
    els.railSyncText.textContent = detail || label;
  }

  function markScanStatus(scan) {
    state.scan = scan;
    const signature = scan?.sourceSignature || "";
    let baseline = "";
    try { baseline = localStorage.getItem(SIGNATURE_KEY) || ""; } catch (_error) { /* file view may not persist */ }
    if (!baseline && signature) {
      try { localStorage.setItem(SIGNATURE_KEY, signature); } catch (_error) { /* no-op */ }
      baseline = signature;
    }
    const changed = !!baseline && !!signature && baseline !== signature;
    if (changed) {
      setSyncStatus("busy", "源码有变化", "图待复核");
    } else {
      setSyncStatus("live", "源码已同步", "源码监听");
    }
    if (scan?.scannedAt) {
      els.footerSource.textContent = `源码扫描 ${new Date(scan.scannedAt).toLocaleString("zh-CN", { hour12: false })} · ${data.meta.sourceNote}`;
    }
  }

  async function loadSnapshot(forceRefresh) {
    if (location.protocol === "file:" || !window.fetch) {
      state.sourceMode = "static";
      setSyncStatus("static", "静态快照", data.meta.verifiedAt);
      renderMetrics();
      return;
    }
    if (state.syncBusy) return;
    state.syncBusy = true;
    els.refreshButton.disabled = true;
    setSyncStatus("busy", forceRefresh ? "正在同步" : "读取源码", "本地服务");
    try {
      const response = await fetch(forceRefresh ? "/api/refresh" : "/api/snapshot", { cache: "no-store", method: forceRefresh ? "POST" : "GET" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      state.sourceMode = "server";
      markScanStatus(payload.scan || payload);
      renderMetrics();
      renderAllGraph();
    } catch (error) {
      state.sourceMode = "static";
      setSyncStatus("error", "本地服务未启动", "静态模式");
      els.footerSource.textContent = `本地服务未启动，展示 ${data.meta.verifiedAt} 的静态图。${data.meta.sourceNote}`;
      renderMetrics();
    } finally {
      state.syncBusy = false;
      els.refreshButton.disabled = false;
    }
  }

  function connectEvents() {
    if (location.protocol === "file:" || typeof EventSource === "undefined") return;
    try {
      state.eventSource = new EventSource("/api/events");
      state.eventSource.onopen = () => setSyncStatus("live", "源码监测", "等待文件变化");
      state.eventSource.onmessage = (event) => {
        if (!event.data) return;
        try {
          const payload = JSON.parse(event.data);
          if (payload.type === "change") {
            setSyncStatus("busy", "源码已变化", "重新同步");
            void loadSnapshot(true);
          }
        } catch (_error) {
          // Ignore malformed keepalive/event payloads; the next filesystem event will retry.
        }
      };
      state.eventSource.onerror = () => {
        setSyncStatus("error", "实时连接断开", "可手动同步");
      };
    } catch (_error) {
      // EventSource is optional; manual refresh and static data remain available.
    }
  }

  function bindGraphControls() {
    els.search.addEventListener("input", () => {
      state.query = els.search.value.trim();
      renderAllGraph();
    });
    els.search.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && state.query) {
        const hit = visibleNodes().find((node) => isSearchHit(node));
        if (hit) selectNode(hit.id);
      }
    });

    els.zoomIn.addEventListener("click", () => zoomBy(1.18));
    els.zoomOut.addEventListener("click", () => zoomBy(1 / 1.18));
    els.fitView.addEventListener("click", fitView);

    els.graphWrap.addEventListener("wheel", (event) => {
      if (event.target.closest("foreignObject")) return;
      event.preventDefault();
      const rect = els.graphWrap.getBoundingClientRect();
      zoomBy(event.deltaY < 0 ? 1.08 : 1 / 1.08, { x: event.clientX - rect.left, y: event.clientY - rect.top });
    }, { passive: false });

    els.graphWrap.addEventListener("pointerdown", (event) => {
      if (event.target.closest(".arch-node")) return;
      state.dragging = true;
      state.lastPointer = { x: event.clientX, y: event.clientY };
      els.graphWrap.classList.add("is-dragging");
      els.graphWrap.setPointerCapture?.(event.pointerId);
    });

    els.graphWrap.addEventListener("pointermove", (event) => {
      if (!state.dragging || !state.lastPointer) return;
      state.pan.x += event.clientX - state.lastPointer.x;
      state.pan.y += event.clientY - state.lastPointer.y;
      state.viewAdjusted = true;
      state.lastPointer = { x: event.clientX, y: event.clientY };
      graphTransform();
    });

    const stopDrag = () => {
      state.dragging = false;
      state.lastPointer = null;
      els.graphWrap.classList.remove("is-dragging");
    };
    els.graphWrap.addEventListener("pointerup", stopDrag);
    els.graphWrap.addEventListener("pointercancel", stopDrag);
    els.graphWrap.addEventListener("click", (event) => {
      if (event.target.closest(".arch-node")) return;
      state.selectedNode = null;
      renderAllGraph();
      els.inspector.innerHTML = `
        <div class="panel-heading"><div><h2>节点详情</h2><p>先选一个节点。</p></div></div>
        <div class="inspector-empty"><div class="empty-mark">⌁</div><strong>从图里点一个节点</strong><span>这里会显示它的上下游、状态、事实和真实源码位置。</span></div>
      `;
    });

    els.refreshButton.addEventListener("click", () => void loadSnapshot(true));
    window.addEventListener("resize", () => {
      // Preserve the user's manual position; only re-fit if the stage is still at its initial scale.
      if (!state.selectedNode && state.query === "" && !state.viewAdjusted) fitView();
    });
  }

  function init() {
    const params = new URLSearchParams(location.search);
    const requestedFlow = params.get("flow");
    const requestedNode = params.get("node");
    const requestedZoom = Number(params.get("zoom"));
    if (requestedFlow === "all" || flowLabels.has(requestedFlow || "")) state.flow = requestedFlow || "all";
    if (requestedNode && nodesById.has(requestedNode)) state.selectedNode = requestedNode;
    renderNav();
    renderStatusFilter();
    renderMetrics();
    renderFlowSummary();
    renderGaps();
    bindGraphControls();
    setFlow(state.flow);
    fitView();
    if (Number.isFinite(requestedZoom) && requestedZoom >= MIN_ZOOM && requestedZoom <= MAX_ZOOM) {
      const rect = els.graphWrap.getBoundingClientRect();
      state.zoom = requestedZoom;
      state.pan.x = (rect.width - STAGE_WIDTH * state.zoom) / 2;
      state.pan.y = (rect.height - STAGE_HEIGHT * state.zoom) / 2;
      state.viewAdjusted = true;
      graphTransform();
    }
    void loadSnapshot(false);
    connectEvents();
  }

  init();
})();
