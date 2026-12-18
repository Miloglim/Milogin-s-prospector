import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { readTestDatabaseConfig } from "./adapters/postgres/config";
import { PostgresCrmRepository } from "./adapters/postgres/repository";
import { PostgresLeadSourcePoolRepository } from "./adapters/postgres/lead-source-pool-repository";
import { fetchFiataDirectory, listFiataCountries } from "./adapters/fiata-directory";
import { sanitizeDirectoryRow, shardCountries, type LeadDirectoryRow } from "./core/lead-directory";
import { serverLog } from "./adapters/logger";

const EXIT_FAILED = 1;
const IMPORT_BATCH = 500;

function flag(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find(arg => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

const has = (name: string): boolean => process.argv.includes(`--${name}`);

/** Minimal RFC4180 reader: quotes, embedded commas/newlines, CRLF. */
function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const body = input.replace(/^\uFEFF/, "");
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]!;
    if (quoted) {
      if (char === '"') {
        if (body[index + 1] === '"') { cell += '"'; index += 1; } else quoted = false;
      } else cell += char;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (char !== "\r") cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const COLUMN_ALIASES: Record<string, string[]> = {
  name: ["company", "companyname", "company_name", "name", "公司", "公司名", "企业名称"],
  country: ["country", "cc", "国家", "国别"],
  email: ["email", "邮箱", "公司邮箱"],
  phone: ["phone", "tel", "telephone", "电话"],
  website: ["website", "site", "url", "官网", "网站"],
  address: ["address", "地址"],
  person: ["person", "contact", "负责人", "联系人"],
  title: ["title", "position", "role", "岗位", "职位"],
};

function columnIndex(header: string[], key: string): number {
  const aliases = COLUMN_ALIASES[key]!;
  return header.findIndex(cell => aliases.includes(cell.trim().toLowerCase().replace(/\s+/g, "")));
}

/** The user's own export/script path: one row per person or per company, merged by source+country+name. */
function readDirectoryCsv(path: string): LeadDirectoryRow[] {
  const table = parseCsv(readFileSync(path, "utf8"));
  const header = table.shift() ?? [];
  const index = {
    name: columnIndex(header, "name"), country: columnIndex(header, "country"), email: columnIndex(header, "email"),
    phone: columnIndex(header, "phone"), website: columnIndex(header, "website"), address: columnIndex(header, "address"),
    person: columnIndex(header, "person"), title: columnIndex(header, "title"),
  };
  if (index.name < 0 || index.country < 0) throw new Error("CSV 缺少公司名或国家列");
  const merged = new Map<string, LeadDirectoryRow>();
  let skipped = 0;
  for (const cells of table) {
    if (!cells.length || cells.every(cell => !cell.trim())) continue;
    const pick = (at: number): string => at >= 0 ? (cells[at] ?? "").trim() : "";
    const result = sanitizeDirectoryRow({
      source: flag("source") ?? "directory",
      name: pick(index.name),
      country: pick(index.country),
      emails: pick(index.email) ? [pick(index.email)] : [],
      phones: pick(index.phone) ? [pick(index.phone)] : [],
      website: pick(index.website) || undefined,
      address: pick(index.address) || undefined,
      persons: pick(index.person) ? [{ name: pick(index.person), title: pick(index.title) }] : [],
    });
    if (!result.ok) { skipped += 1; continue; }
    const row = result.data;
    const key = `${row.source}|${row.country}|${row.name.toLowerCase()}`;
    const existing = merged.get(key);
    if (!existing) { merged.set(key, { ...row }); continue; }
    for (const email of row.emails) if (!existing.emails.includes(email)) existing.emails.push(email);
    for (const phone of row.phones) if (!existing.phones.includes(phone)) existing.phones.push(phone);
    existing.website ??= row.website;
    existing.address ??= row.address;
    for (const person of row.persons) {
      if (!existing.persons.some(item => item.name === person.name && item.title === person.title)) existing.persons.push(person);
    }
  }
  if (skipped) serverLog.write("WARN", "crm.cli.directory", `CSV 跳过 ${skipped} 行（缺公司名或国家无效）`);
  return [...merged.values()];
}

async function writeRows(repo: PostgresLeadSourcePoolRepository, rows: LeadDirectoryRow[], queryKey: string): Promise<{ written: number; inserted: number; updated: number; unchanged: number }> {
  const total = { written: 0, inserted: 0, updated: 0, unchanged: 0 };
  for (let start = 0; start < rows.length; start += IMPORT_BATCH) {
    const result = await repo.importDirectory(rows.slice(start, start + IMPORT_BATCH), queryKey);
    if (!result.ok) { serverLog.write("ERROR", "crm.cli.directory", result.error.message); break; }
    total.written += result.data.written;
    total.inserted += result.data.inserted;
    total.updated += result.data.updated;
    total.unchanged += result.data.unchanged;
    serverLog.write("INFO", "crm.cli.directory", `已处理 ${total.written + total.unchanged}/${rows.length}`);
  }
  return total;
}

async function main(): Promise<void> {
  const pool = new Pool(readTestDatabaseConfig());
  try {
    const repository = new PostgresCrmRepository(pool, serverLog);
    const migrated = await repository.migrate();
    if (!migrated.ok) {
      serverLog.write("ERROR", "crm.pg.cli", migrated.error.message);
      process.exitCode = EXIT_FAILED;
      return;
    }
    const directory = new PostgresLeadSourcePoolRepository(pool, serverLog);
    const directoryMigrated = await directory.migrate();
    if (!directoryMigrated.ok) {
      serverLog.write("ERROR", "crm.pg.cli", directoryMigrated.error.message);
      process.exitCode = EXIT_FAILED;
      return;
    }
    const command = process.argv[2] ?? "";

    if (command === "directory:pull") {
      const requested = (flag("countries") ?? "").trim();
      const all = !requested || requested === "all"
        ? await listFiataCountries()
        : requested.split(",").map(value => value.trim().toLowerCase()).filter(value => /^[a-z]{2}$/.test(value));
      if (!all.length) throw new Error("没有有效的国家代码");
      const shardDays = Math.max(1, Number(flag("shard") ?? 1) || 1);
      const cursor = Number(flag("cursor") ?? 0) || 0;
      const { picked: countries } = shardCountries(all, shardDays, cursor);
      const limit = Number(flag("limit") ?? 0) || 0;
      const stateResult = has("full") ? null : await directory.pageStates("fiata");
      const previous = stateResult?.ok ? stateResult.data : new Map();
      serverLog.write("INFO", "crm.cli.directory", `FIATA 拉取开始 countries=${countries.length}/${all.length} shard=${shardDays} 缓存页=${previous.size}${limit ? ` limit=${limit}` : ""}`);
      const startedAt = Date.now();
      const { rows, failed, pages, unchanged } = await fetchFiataDirectory(countries, { previous });
      const imported = limit ? rows.slice(0, limit) : rows;
      const withEmail = imported.filter(row => row.emails.length).length;
      const withPerson = imported.filter(row => row.persons.length).length;
      serverLog.write("INFO", "crm.cli.directory", `拉取完成 ${imported.length} 家 邮箱 ${withEmail} 负责人 ${withPerson} 页面未变 ${unchanged} 失败 ${failed.length} 用时 ${Date.now() - startedAt}ms`);
      if (failed.length) serverLog.write("WARN", "crm.cli.directory", `失败国家: ${failed.slice(0, 10).map(item => `${item.country}:${item.error}`).join(" ")}`);
      if (has("dry")) { process.exitCode = 0; return; }
      const stats = await writeRows(directory, imported, "directory:fiata");
      await directory.savePageStates("fiata", pages.map(page => ({ pageKey: page.country, hash: page.hash, rows: page.rows })));
      serverLog.write("INFO", "crm.cli.directory", `写入公海 新增 ${stats.inserted} 更新 ${stats.updated} 未变 ${stats.unchanged}`);
      return;
    }

    if (command === "directory:import") {
      const file = flag("file");
      if (!file) throw new Error("请用 --file=path.csv 指定文件");
      const rows = readDirectoryCsv(file);
      serverLog.write("INFO", "crm.cli.directory", `CSV 读取 ${rows.length} 家 source=${flag("source") ?? "directory"}`);
      if (has("dry")) { process.exitCode = 0; return; }
      const stats = await writeRows(directory, rows, "directory:import");
      serverLog.write("INFO", "crm.cli.directory", `写入公海 新增 ${stats.inserted} 更新 ${stats.updated} 未变 ${stats.unchanged}`);
      return;
    }

    const resultCount = await pool.query("SELECT count(*)::int AS count FROM crm_schema_migrations");
    serverLog.write("INFO", "crm.pg.cli", `PG 连接与 schema 就绪，迁移数=${resultCount.rows[0].count}`);
  } finally { await pool.end(); }
}

void main().catch((error: unknown) => {
  serverLog.write("ERROR", "crm.pg.cli", error instanceof Error ? error.message : "启动失败，请先启动隔离测试 PG 并检查本机配置");
  process.exitCode = EXIT_FAILED;
});
