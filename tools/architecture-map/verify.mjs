import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { buildSnapshot } from "./scan.mjs";

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TOOL_DIR, "..", "..");
const context = { window: {} };
vm.runInNewContext(readFileSync(path.join(TOOL_DIR, "architecture-data.js"), "utf8"), context);
const data = context.window.ARCHITECTURE_DATA;

assert.ok(data, "architecture data must load");
assert.ok(Array.isArray(data.nodes) && data.nodes.length > 0, "nodes are required");
assert.ok(Array.isArray(data.edges) && data.edges.length > 0, "edges are required");

const nodeIds = new Set(data.nodes.map((node) => node.id));
assert.equal(nodeIds.size, data.nodes.length, "node ids must be unique");
const statuses = new Set(["closed", "conditional", "gap", "retired"]);
for (const node of data.nodes) {
  assert.ok(statuses.has(node.status), `unknown node status: ${node.id}`);
  assert.ok(data.layers.some((layer) => layer.id === node.layer), `unknown layer: ${node.id}`);
  for (const sourcePath of node.sourcePaths || []) {
    const absolute = path.isAbsolute(sourcePath) ? sourcePath : path.join(ROOT, sourcePath);
    assert.ok(existsSync(absolute), `missing source path for ${node.id}: ${sourcePath}`);
  }
}

for (const edge of data.edges) {
  assert.ok(nodeIds.has(edge.from), `unknown edge source: ${edge.id}`);
  assert.ok(nodeIds.has(edge.to), `unknown edge target: ${edge.id}`);
  assert.ok(statuses.has(edge.status), `unknown edge status: ${edge.id}`);
}

for (const [flowId, ids] of Object.entries(data.flowNodes)) {
  assert.ok(data.flows.some((flow) => flow.id === flowId), `unknown flow: ${flowId}`);
  for (const id of ids) assert.ok(nodeIds.has(id), `unknown flow node: ${flowId}/${id}`);
}

for (const gap of data.gaps) {
  assert.ok(gap.title && gap.summary && gap.next, `incomplete gap: ${gap.id}`);
  assert.ok(["high", "medium", "low"].includes(gap.severity), `unknown gap severity: ${gap.id}`);
}

const scan = buildSnapshot();
assert.ok(scan.inventory.sourceFiles > 0, "source inventory must not be empty");
assert.ok(scan.inventory.ipcChannels > 0, "IPC channel inventory must not be empty");
assert.ok(scan.inventory.httpRoutes > 0, "HTTP route inventory must not be empty");
assert.equal(scan.missingMapSources.length, 0, `missing map sources: ${scan.warnings.join(", ")}`);

console.log(`verified ${data.nodes.length} nodes, ${data.edges.length} edges, ${data.flows.length} flows, ${data.gaps.length} boundaries`);
console.log(`inventory: ${scan.inventory.sourceFiles} files, ${scan.inventory.ipcChannels} IPC channels, ${scan.inventory.ipcHandlers} IPC handlers, ${scan.inventory.httpRoutes} HTTP routes`);
