import * as crypto from "crypto";
import { getDb, saveDatabase } from "../db";
import { emailAccounts, type EmailAccountRow, type InsertEmailAccountRow } from "../db/schema/accounts";
import { eq } from "drizzle-orm";
import { okResult, failResult, type Result } from "../errors";
import { Log } from "../logger";
import { getMasterKey } from "../secret-store";
import { describeMailError } from "../core/mail-error";
import { DEFAULT_MAIL_SERVERS } from "../../shared/mail-defaults";

// ── 密钥管理（P0-1）────────────────────────────────────────────
// 主密钥来自 secret-store（safeStorage/DPAPI 或机器指纹派生），不再硬编码。
// LEGACY_KEY 仅用于一次性迁移旧密文 —— 迁移完成后旧密钥对已重封装的数据不再有效，
// 即便随 asar 泄露也解不出迁移后的密文。
const LEGACY_KEY = Buffer.from("prospector-dev-key-32chars!!".padEnd(32, "!").slice(0, 32), "utf-8");

const ALGORITHM = "aes-256-gcm";

function encryptWith(key: Buffer, plaintext: string): string {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf-8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  // 格式: iv:tag:ciphertext (hex 编码)
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptWith(key: Buffer, encrypted: string): string {
  const parts = encrypted.split(":");
  if (parts.length !== 3) throw new Error("无效的加密格式");
  const [ivHex, tagHex, dataHex] = parts as [string, string, string];
  const iv = Buffer.from(ivHex, "hex");
  const tag = Buffer.from(tagHex, "hex");
  const data = Buffer.from(dataHex, "hex");
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf-8");
}

/** 加密密码 — 主密钥（safeStorage 保护）+ 随机 IV */
export function encryptPassword(plaintext: string): string {
  return encryptWith(getMasterKey(), plaintext);
}

/** 解密密码 — 主密钥优先，失败回落旧密钥（迁移前的存量密文） */
function decryptPassword(encrypted: string): string {
  try {
    return decryptWith(getMasterKey(), encrypted);
  } catch {
    return decryptWith(LEGACY_KEY, encrypted);
  }
}

/** 启动迁移：把旧密钥加密的存量密文重封装为主密钥（幂等，调用一次即可） */
export function migrateAccountPasswords(): void {
  const rows = getDb().select().from(emailAccounts).all();
  let migrated = 0;
  for (const r of rows) {
    const raw = r.encryptedPass;
    if (!raw || !raw.includes(":")) continue; // 明文旧行由 getDecryptedPassword 兼容读取
    try {
      decryptWith(getMasterKey(), raw);
      continue; // 已是新密钥
    } catch { /* 需要迁移 */ }
    try {
      const plain = decryptWith(LEGACY_KEY, raw);
      getDb().update(emailAccounts)
        .set({ encryptedPass: encryptWith(getMasterKey(), plain) })
        .where(eq(emailAccounts.id, r.id)).run();
      migrated++;
    } catch {
      Log.error("account.migrate", `账号 ${r.email} 密文既非本机密钥也非旧密钥，无法迁移`);
    }
  }
  if (migrated > 0) {
    saveDatabase();
    Log.info("account.migrate", `${migrated} 个账号密文已迁移至 safeStorage 主密钥`);
  }
}

/**
 * 阿里企业邮箱旧域名（*.mxhichina.com）改成官方新域名（*.qiye.aliyun.com）。
 * 只改写正好等于旧默认值的账号，用户自定义过的服务器地址不动；幂等。
 */
export function migrateLegacyMailHosts(): void {
  const legacy = { imapHost: "imap.mxhichina.com", smtpHost: "smtp.mxhichina.com" };
  const rows = getDb().select().from(emailAccounts).all();
  let migrated = 0;
  for (const r of rows) {
    const patch: { imapHost?: string; smtpHost?: string } = {};
    if (r.imapHost === legacy.imapHost) patch.imapHost = DEFAULT_MAIL_SERVERS.imapHost;
    if (r.smtpHost === legacy.smtpHost) patch.smtpHost = DEFAULT_MAIL_SERVERS.smtpHost;
    if (!patch.imapHost && !patch.smtpHost) continue;
    getDb().update(emailAccounts).set(patch).where(eq(emailAccounts.id, r.id)).run();
    migrated++;
  }
  if (migrated > 0) {
    saveDatabase();
    Log.info("account.migrate", `${migrated} 个账号邮箱服务器已从旧域名切到阿里官方新域名`);
  }
}

// ── 验证器 ──

interface ValidateInput {
  email: string;
  smtpHost: string; smtpPort: number;
  imapHost?: string; imapPort?: number;
  password: string; // 明文（保存前验证用）
}

interface ValidateResult {
  smtpOk: boolean; smtpError?: string;
  imapConfigured: boolean; imapOk: boolean; imapError?: string;
}

const VALIDATION_TIMEOUT_MS = 8_000;

/** Mail providers or corporate proxies can leave sockets half-open; cap the whole check. */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 连接验证超时`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/** 验证 SMTP：真实建立连接并 AUTH LOGIN 认证（不只是 TCP 握手） */
async function validateSmtp(host: string, port: number, email: string, password: string): Promise<{ ok: boolean; error?: string }> {
  let transporter: ReturnType<typeof import("nodemailer").createTransport> | null = null;
  try {
    const nodemailer = require("nodemailer") as typeof import("nodemailer");
    transporter = nodemailer.createTransport({
      host, port,
      secure: port === 465,
      requireTLS: port !== 465,        // 587/25 强制 STARTTLS
      auth: { user: email, pass: password },
      connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000,
      tls: { rejectUnauthorized: true }, // P0-3：证书校验开启
    });
    await transporter.verify();         // 完整 EHLO + AUTH 流程，凭据错即抛
    return { ok: true };
  } catch (err: unknown) {
    return { ok: false, error: describeMailError(err, 'SMTP') };
  } finally {
    try { transporter?.close(); } catch { /* 已关闭 */ }
  }
}

/** 验证 IMAP：真实 LOGIN（不只是 TLS 握手） */
async function validateImap(host: string, port: number, email: string, password: string): Promise<{ ok: boolean; error?: string }> {
  let client: import("imapflow").ImapFlow | null = null;
  try {
    const imapflow = require("imapflow") as typeof import("imapflow");
    client = new imapflow.ImapFlow({
      host, port, secure: (port || 993) === 993,
      auth: { user: email, pass: password },
      logger: false,
      connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000,
      tls: { rejectUnauthorized: true }, // P0-3：证书校验开启
    });
    // 测试连接同样会遭遇 socket 超时；不接 error 会冒成未捕获异常。
    client.on("error", (error: Error) => {
      Log.warn("account.imap", `${email} IMAP 连接错误: ${error instanceof Error ? error.message : String(error)}`);
    });
    await client.connect();              // 触发 IMAP LOGIN，认证失败即抛
    await client.logout();
    return { ok: true };
  } catch (err: unknown) {
    return { ok: false, error: describeMailError(err, 'IMAP') };
  } finally {
    try { client?.close(); } catch { /* 已关闭 */ }
  }
}

// ── CRUD ──

export type AccountProjection = Omit<EmailAccountRow, "encryptedPass">;

/** 账号列表（P0-1 投影：密文不出主进程） */
export async function listAccounts(): Promise<Result<AccountProjection[]>> {
  const rows = getDb().select().from(emailAccounts).all();
  return okResult(rows.map(({ encryptedPass: _omit, ...rest }) => rest));
}

export async function upsertAccount(
  input: InsertEmailAccountRow & { password?: string; id?: number; validateConnection?: boolean }
): Promise<Result<AccountProjection>> {
  const isEdit = !!input.id;
  const email = input.email?.trim().toLowerCase() ?? "";
  Log.debug("account.upsert", `email=${email} isEdit=${isEdit}`);

  if (!email || !input.smtpHost) return failResult("email、smtpHost 必填");
  if (!isEdit && !input.password) return failResult("新增时密码必填");

  // 端口留空时按默认邮箱服务补齐，避免存下空端口导致发信/收信直接失败。
  const smtpPort = Number(input.smtpPort) || DEFAULT_MAIL_SERVERS.smtpPort;
  const imapPort = input.imapHost ? (Number(input.imapPort) || DEFAULT_MAIL_SERVERS.imapPort) : input.imapPort;
  const isActive = input.isActive === 0 || (input.isActive as unknown) === false ? 0 : 1;

  let receiveVerified = false;
  // ponytail: 编辑模式无密码 → 跳过验证，保留原密码；有密码 → 重新验证+加密
  if ((!isEdit || input.password) && input.validateConnection !== false) {
    const pass = input.password!;
    const smtpResult = await withTimeout(validateSmtp(input.smtpHost, smtpPort, email, pass), VALIDATION_TIMEOUT_MS, "SMTP");
    if (!smtpResult.ok) {
      Log.warn("account.verify", `SMTP 验证失败 ${email}: ${smtpResult.error}`);
      return failResult(`SMTP 连接失败: ${smtpResult.error}`);
    }

    if (input.imapHost) {
      const imapResult = await withTimeout(validateImap(input.imapHost, imapPort || DEFAULT_MAIL_SERVERS.imapPort, email, pass), VALIDATION_TIMEOUT_MS, "IMAP");
      if (!imapResult.ok) {
        Log.warn("account.verify", `IMAP 验证失败 ${email}: ${imapResult.error}`);
        return failResult(`IMAP 连接失败: ${imapResult.error}`);
      }
      receiveVerified = true;
    }
  }

  // 加密密码（编辑无密码则保留原值）
  const encryptedPass = input.password ? encryptPassword(input.password) : undefined;

  const existing = isEdit
    ? getDb().select().from(emailAccounts).where(eq(emailAccounts.id, input.id!)).get()
    : getDb().select().from(emailAccounts).where(eq(emailAccounts.email, email)).get();

  const now = new Date().toISOString();

  if (existing) {
    const duplicate = getDb().select({ id: emailAccounts.id }).from(emailAccounts)
      .where(eq(emailAccounts.email, email)).get();
    if (duplicate && duplicate.id !== existing.id) {
      return failResult("该邮箱已被其他发信账号使用");
    }
    const updateData: Record<string, unknown> = {
      email,
      smtpHost: input.smtpHost, smtpPort,
      imapHost: input.imapHost, imapPort: input.imapHost ? imapPort : null,
      isActive,
      displayName: input.displayName, signature: input.signature,
    };
    if (encryptedPass) updateData.encryptedPass = encryptedPass;
    if (receiveVerified || !input.imapHost) {
      updateData.fetchFailCount = 0;
      updateData.lastFetchError = null;
    }
    getDb().update(emailAccounts).set(updateData).where(eq(emailAccounts.id, existing.id)).run();
    saveDatabase();
    const updated = getDb().select().from(emailAccounts)
      .where(eq(emailAccounts.id, existing.id)).get()!;
    Log.info("account.upsert", `${input.email} 已更新`);
    const { encryptedPass: _u, ...updatedRest } = updated;
    return okResult(updatedRest);
  }

  getDb().insert(emailAccounts).values({
    ...input,
    email,
    smtpPort,
    imapPort: input.imapHost ? imapPort : input.imapPort,
    isActive,
    encryptedPass: encryptedPass!,
    createdAt: now,
  }).run();
  saveDatabase();

  const created = getDb().select().from(emailAccounts)
    .where(eq(emailAccounts.email, email)).get()!;
  Log.info("account.upsert", `${input.email} 已创建`);
  const { encryptedPass: _c, ...createdRest } = created;
  return okResult(createdRest);
}

export async function deleteAccount(id: number): Promise<Result<void>> {
  Log.debug("account.delete", `id=${id}`);

  if (!Number.isInteger(id) || id <= 0) return failResult("无效的 ID");

  const existing = getDb().select().from(emailAccounts).where(eq(emailAccounts.id, id)).get();
  if (!existing) return failResult("账号不存在");

  getDb().delete(emailAccounts).where(eq(emailAccounts.id, id)).run();
  saveDatabase();
  return okResult(undefined);
}

/** 获取解密后的密码（仅 internal 使用，不暴露到 IPC） */
export function getDecryptedPassword(id: number): Result<string> {
  const account = getDb().select().from(emailAccounts).where(eq(emailAccounts.id, id)).get();
  if (!account) return failResult("账号不存在");
  const raw = account.encryptedPass;
  // ponytail: 旧格式（非 iv:tag:ciphertext）当明文，兼容加密引入前的账号
  if (!raw.includes(":")) return okResult(raw);
  try {
    return okResult(decryptPassword(raw));
  } catch (err: unknown) {
    return failResult("解密失败", err);
  }
}

/** 验证已有账号的连通性 */
export async function validateAccount(id: number): Promise<Result<ValidateResult>> {
  const account = getDb().select().from(emailAccounts).where(eq(emailAccounts.id, id)).get();
  if (!account) return failResult("账号不存在");

  const password = getDecryptedPassword(id);
  if (!password.success) return failResult(password.error);

  const smtpOk = account.smtpHost
    ? await withTimeout(validateSmtp(account.smtpHost, account.smtpPort || DEFAULT_MAIL_SERVERS.smtpPort, account.email, password.data), VALIDATION_TIMEOUT_MS, "SMTP")
    : { ok: false, error: "未配置 SMTP" };

  const imapConfigured = !!account.imapHost;
  const imapOk = imapConfigured
    ? await withTimeout(validateImap(account.imapHost!, account.imapPort || DEFAULT_MAIL_SERVERS.imapPort, account.email, password.data), VALIDATION_TIMEOUT_MS, "IMAP")
    : { ok: false };

  return okResult({ smtpOk: smtpOk.ok, smtpError: smtpOk.error, imapConfigured, imapOk: imapOk.ok, imapError: imapOk.error });
}
