import { describe, expect, it } from "vitest";
// @ts-expect-error 运行时脚本是纯 ESM，tsconfig 不覆盖 tests 目录
import { buildCatalog } from "../../scripts/auto-qa/catalog.mjs";
// @ts-expect-error 同上
import { buildCases, classify, failureSignature, nextAction, runContractChecks, triage } from "../../scripts/auto-qa/loop.mjs";
// @ts-expect-error 同上
import { scanTaggedCases } from "../../scripts/auto-qa/daily.mjs";

describe("auto QA loop", () => {
  it("功能清单来自真实源码且每个通道都有归属", () => {
    const catalog = buildCatalog();
    expect(catalog.totals.channels).toBeGreaterThan(200);
    expect(catalog.totals.routes).toBeGreaterThan(10);
    expect(catalog.totals.testFiles).toBeGreaterThan(300);
    expect(catalog.unresolved).toEqual([]);
    const owned = new Set(catalog.features.flatMap((feature: { channels: { channel: string }[] }) => feature.channels.map(item => item.channel)));
    expect(owned.size).toBe(catalog.channels.length);
  });

  it("契约检查能发现无处理器、重复注册和缺路由", () => {
    const catalog = buildCatalog();
    const results = runContractChecks(catalog);
    const failures = [...results.values()].filter((item: { status: string }) => item.status === "fail");
    expect(failures).toEqual([]);
    const cases = buildCases(catalog);
    expect(cases.some(item => item.id.startsWith("contract:ipc:"))).toBe(true);
    expect(cases.some(item => item.id === "contract:route:/inbox")).toBe(true);
  });

  it("失败签名去掉行号后可按根因聚合", () => {
    const a = failureSignature(["Error: boom\n    at run (D:/x/file.ts:12:3)"]);
    const b = failureSignature(["Error: boom\n    at run (D:/x/file.ts:99:7)"]);
    expect(a).toBe(b);
    expect(classify("connect ECONNREFUSED 127.0.0.1:5432", new Set())).toBe("env");
    expect(classify("AssertionError: expected 2 to be 3", new Set())).toBe("product");
    expect(classify("AssertionError: expected 2 to be 3", new Set(["AssertionError: expected 2 to be 3"]))).toBe("baseline");
  });

  it("分诊按签名建组并推进下一步", () => {
    const state = {
      version: 1,
      baseline: {},
      cases: {
        "suite:a": { id: "suite:a", feature: "inbox", kind: "suite", title: "a", status: "fail", summary: "x", evidence: [], signature: "boom" },
        "suite:b": { id: "suite:b", feature: "inbox", kind: "suite", title: "b", status: "fail", summary: "y", evidence: [], signature: "boom" },
        "suite:c": { id: "suite:c", feature: "inbox", kind: "suite", title: "c", status: "pass", summary: "", evidence: [] },
      },
      groups: {},
    };
    const groups = triage(state);
    expect(Object.keys(groups)).toHaveLength(1);
    expect(groups.G1.caseIds).toEqual(["suite:a", "suite:b"]);
    expect(groups.G1.classification).toBe("product");
    expect(nextAction(state)).toEqual({ action: "repair", groups: ["G1"] });
    groups.G1.status = "closed";
    expect(nextAction(state)).toEqual({ action: "done" });
  });

  it("每日用例按标记提取并生成稳定指纹", () => {
    const source = [
      "// qa-daily:2026-12-03",
      "it('查询空结果', async () => {",
      "  expect(await list({ q: 'x' })).toEqual({ ok: true, data: [] });",
      "});",
    ].join("\n");
    const first = scanTaggedCases(source, "2026-12-03");
    expect(first).toHaveLength(1);
    expect(first[0].title).toBe("查询空结果");
    expect(scanTaggedCases(source, "2026-12-03")[0].blockHash).toBe(first[0].blockHash);
    const changed = source.replace("data: []", "data: [1]");
    expect(scanTaggedCases(changed, "2026-12-03")[0].blockHash).not.toBe(first[0].blockHash);
    expect(scanTaggedCases(source, "2026-12-04")).toHaveLength(0);
  });
});
