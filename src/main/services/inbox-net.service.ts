import * as tls from "tls";
import * as net from "net";
import * as path from "path";
import * as fs from "fs";
import * as imapflow from "imapflow";
import { simpleParser } from "mailparser";
import { Log } from "../logger";
import { failResult, okResult, type Result } from "../errors";
import { getDb, getRawDb, saveDatabase } from "../db";
import { inboxMessages } from "../db/schema/inbox";
import { emailAccounts, type EmailAccountRow } from "../db/schema/accounts";
import { interactions } from "../db/schema/interactions";
import { eq, and, sql, isNull } from "drizzle-orm";
import { getDecryptedPassword } from "./account.service";
import * as InboxService from "./inbox.service";
import {
  INBOX_IMAP_BATCH_LIMIT,
  INBOX_INITIAL_IMPORT_LIMIT,
  INBOX_RECENT_BACKFILL_COUNT,
  selectInboxUidBatch,
} from "../core/inbox-fetch";
import { describeMailError, mailErrorDiagnostic } from "../core/mail-error";
import { inlineImageParts, preferredTextPart, type InlineImagePart, type TextPartCandidate } from "../core/mime-text-part";
import { INBOX_FETCH_PHASES, type InboxFetchPhase } from "../../shared/inbox";
import type { CenterContactRef } from "../../shared/online-crm";

// ── 拉取时间窗口（天）──
// 只拉最近 N 天；批量内用账号 UID 游标继续，避免历史全量扫描或重复扫同一批。
const FETCH_DAYS = 5;
const BOUNCE_DEEP_MIN_INTERVAL_MS = 60 * 60_000;
const bounceDeepLastRun = new Map<number, number>();
const POP3_FETCH_LIMIT = 40;
const INLINE_IMAGE_BUDGET_BYTES = 12 * 1024 * 1024;
const INLINE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
const BODY_FALLBACK_MAX_DELTA_MS = 10 * 60_000;
const MAX_TEXT_PART_BYTES = 8 * 1024 * 1024;
const TEXT_PART_CHUNK_BYTES = 64 * 1024;

export interface ManualSentCenterMatch {
  id: number;
  email: string;
  centerReference: CenterContactRef;
}

/** Pure mapping from a detected Sent message to campaign stop signals. */
export function manualSentTargets(
  recipients: readonly string[],
  localContactIds: readonly number[],
  centerByEmail: ReadonlyMap<string, ManualSentCenterMatch>,
  centerScope: string | null,
): Array<{ contactId: number; centerReference?: CenterContactRef; centerScope?: string }> {
  const targets: Array<{ contactId: number; centerReference?: CenterContactRef; centerScope?: string }> = [];
  const centerIds = new Set<number>();
  for (const email of new Set(recipients.map(value => value.trim().toLowerCase()))) {
    const row = centerByEmail.get(email);
    if (!row || centerIds.has(row.id)) continue;
    centerIds.add(row.id);
    targets.push({ contactId: row.id, centerReference: row.centerReference, centerScope: centerScope ?? undefined });
  }
  for (const contactId of new Set(localContactIds)) {
    if (centerIds.has(contactId)) continue;
    targets.push({ contactId });
  }
  return targets;
}

// ── POP3 端口检测 ──

export function isPop3Port(port: number): boolean {
  return port === 110 || port === 995;
}

// ── mailparser 统一解析 ──

async function parseRawEmail(rawSource: string | Buffer): Promise<{
  subject: string; fromEmail: string; fromName: string | null;
  to: string[]; cc: string[];
  bodyText: string; bodyHtml: string; date: string;
} | null> {
  try {
    // Buffer（IMAP）直接解析保字节；string（POP3 latin1 保字节）转回 Buffer 再解析，避免双重转码破坏 MIME/中文/签名
    const input = typeof rawSource === "string" ? Buffer.from(rawSource, "latin1") : rawSource;
    const parsed = await simpleParser(input);
    const fromAddr = parsed.from?.value?.[0]?.address || "";
    const fromName = parsed.from?.value?.[0]?.name || null;
    // mailparser: to/cc 可能是单个 AddressObject 或数组，统一归一化成地址列表
    const normAddr = (v: unknown): string[] => {
      if (!v) return [];
      const list = Array.isArray(v) ? v : [v];
      return list.flatMap((x) => ((x as { value?: Array<{ address?: string }> })?.value || []).map(a => a.address || "")).filter(Boolean);
    };
    const to = normAddr(parsed.to);
    const cc = normAddr(parsed.cc);
    const subject = parsed.subject || "(无主题)";
    const bodyText = parsed.text || "";
    const bodyHtml = embedParsedInlineImages(parsed.html || parsed.text || "", parsed.attachments || []);

    const d = parsed.date || new Date();
    const dp = d.toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
    const tp = d.toLocaleTimeString("en-CA", { timeZone: "Asia/Shanghai", hour12: false });
    const date = `${dp}T${tp}+08:00`;

    return { subject, fromEmail: fromAddr, fromName, to, cc, bodyText, bodyHtml, date };
  } catch {
    return null;
  }
}

function embedParsedInlineImages(
  html: string,
  attachments: Array<{ cid?: string; contentType?: string; content?: Buffer | Uint8Array }>,
): string {
  if (!html || !/cid:/i.test(html)) return html;
  let budget = INLINE_IMAGE_BUDGET_BYTES;
  let output = html;
  for (const attachment of attachments) {
    const cid = String(attachment.cid || '').trim().replace(/^<|>$/g, '');
    const content = attachment.content ? Buffer.from(attachment.content) : null;
    if (!cid || !content?.length || content.length > budget) continue;
    const type = attachment.contentType || 'image/png';
    if (!type.startsWith('image/')) continue;
    output = output.replace(new RegExp(`cid:${escapeRegExp(cid)}`, 'gi'), `data:${type};base64,${content.toString('base64')}`);
    budget -= content.length;
    if (budget <= 0) break;
  }
  return output;
}

// ── POP3 底层（参考旧 PE，latin1 保字节完整性）──

type Pop3Socket = tls.TLSSocket | net.Socket;

function pop3Connect(host: string, port: number): Promise<Pop3Socket> {
  return new Promise((resolve, reject) => {
    // P0-3: 恢复证书校验（默认 rejectUnauthorized=true）
    const sock = tls.connect({ host, port }, () => resolve(sock));
    sock.on("error", reject);
    setTimeout(() => { sock.destroy(); reject(new Error("连接超时")); }, 15000);
  });
}

function pop3ReadLine(sock: Pop3Socket, timeoutMs = 20000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => { sock.removeAllListeners("data"); reject(new Error("读行超时")); }, timeoutMs);
    const onData = (d: Buffer) => {
      buf += d.toString("latin1");
      const rn = buf.indexOf("\r\n");
      const n = buf.indexOf("\n");
      const end = rn >= 0 ? rn : n;
      if (end >= 0) {
        clearTimeout(timer);
        sock.removeListener("data", onData);
        resolve(buf.slice(0, end).trim());
      }
    };
    sock.on("data", onData);
  });
}

/** 读取多行响应（UIDL/LIST），检测 \r\n.\r\n 终止 */
function pop3ReadMulti(sock: Pop3Socket, timeoutMs = 45000): Promise<string[]> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => {
      sock.removeAllListeners("data");
      reject(new Error("读多行超时"));
    }, timeoutMs);
    const onData = (d: Buffer) => {
      buf += d.toString("latin1");
      // -ERR 单行错误立即返回
      if (buf.length < 200 && /^\s*-ERR/i.test(buf) && buf.includes("\n")) {
        clearTimeout(timer);
        sock.removeListener("data", onData);
        return resolve([buf.replace(/[\r\n].*/, "").trim()]);
      }
      if (/\r?\n\.\r?\n/.test(buf)) {
        clearTimeout(timer);
        sock.removeListener("data", onData);
        const lines = buf.replace(/\r?\n\.\r?\n.*/, "").split(/\r?\n/);
        // 首行是 +OK，去掉
        resolve(lines.length > 1 && /^[+-]/.test(lines[0]!) ? lines.slice(1) : lines);
      }
    };
    sock.on("data", onData);
  });
}

/** 读取 RETR 原始响应，返回完整 raw source */
function pop3ReadRaw(sock: Pop3Socket, timeoutMs = 60000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => {
      sock.removeAllListeners("data");
      reject(new Error("RETR 读超时"));
    }, timeoutMs);
    const onData = (d: Buffer) => {
      buf += d.toString("latin1");
      if (/\r?\n\.\r?\n/.test(buf)) {
        clearTimeout(timer);
        sock.removeListener("data", onData);
        // 去掉终止标记 \r\n.\r\n，拆出行，去首行 +OK 和末行 .
        const lines = buf.replace(/\r?\n\.\r?\n.*/, "").split(/\r?\n/);
        // dot-stuffing: 行首 .. → .
        const unstuffed = lines.slice(1).map(l => l.startsWith("..") ? l.slice(1) : l);
        resolve(unstuffed.join("\r\n"));
      }
    };
    sock.on("data", onData);
  });
}

function pop3Cmd(sock: Pop3Socket, cmd: string): Promise<string[]> {
  sock.write(cmd + "\r\n");
  if (cmd === "QUIT") return Promise.resolve([]);
  if (cmd.startsWith("RETR")) return pop3ReadRaw(sock).then(raw => [raw]);
  if (cmd.startsWith("LIST") || cmd.startsWith("UIDL")) return pop3ReadMulti(sock);
  return pop3ReadLine(sock).then(line => [line]);
}

// ── POP3 抓取 ──

async function doPop3Fetch(accountId: number): Promise<Result<InboxService.InboxMessageRow[]>> {
  const account = getDb().select().from(emailAccounts).where(eq(emailAccounts.id, accountId)).get();
  if (!account) return failResult("账号未找到");
  if (!account.imapHost) return failResult("未配置 POP3/IMAP 服务器");

  const passRes = getDecryptedPassword(account.id);
  if (!passRes.success) return failResult("账号密码解密失败: " + passRes.error);

  const host = account.imapHost;
  const port = account.imapPort || 995;

  Log.debug("inbox.pop3", `连接 POP3 ${host}:${port}`);

  let sock: Pop3Socket | undefined;
  try {
    pushProgress(accountId, account.email, INBOX_FETCH_PHASES.CONNECTING, 0, 0, 0, 0, "正在连接 POP3 服务器");
    sock = await pop3Connect(host, port);
    await pop3ReadLine(sock, 15000); // greeting

    const userRes = await pop3Cmd(sock, `USER ${account.email}`);
    if (!userRes[0]?.startsWith("+OK")) { sock.destroy(); return failResult(`POP3 USER 失败: ${userRes[0]}`); }

    const passRes2 = await pop3Cmd(sock, `PASS ${passRes.data}`);
    if (!passRes2[0]?.startsWith("+OK")) { sock.destroy(); return failResult(`POP3 认证失败: ${passRes2[0]}`); }

    pushProgress(accountId, account.email, INBOX_FETCH_PHASES.SEARCHING, 0, 0, 0, 0, "正在读取服务器邮件数量");
    const statRes = await pop3Cmd(sock, "STAT");
    const statMatch = statRes[0]?.match(/^\+OK\s+(\d+)/);
    const total = statMatch ? parseInt(statMatch[1]!, 10) : 0;
    Log.info("inbox.pop3", `${account.email}: ${total} 封邮件`);

    if (total === 0) { sock.write("QUIT\r\n"); sock.destroy(); return okResult([]); }

    // UIDL
    const uidMap = new Map<number, string>();
    try {
      const uidlRes = await pop3Cmd(sock, "UIDL");
      if (uidlRes[0]?.startsWith("-ERR")) {
        // 降级 LIST
        const listRes = await pop3Cmd(sock, "LIST");
        for (const line of listRes) {
          const m = line.match(/^(\d+)\s+/);
          if (m) uidMap.set(parseInt(m[1]!, 10), String(m[1]));
        }
      } else {
        for (const line of uidlRes) {
          const m = line.match(/^(\d+)\s+(.+)/);
          if (m) uidMap.set(parseInt(m[1]!, 10), m[2]!);
        }
      }
    } catch {
      // UIDL 超时，降级 LIST
      const listRes = await pop3Cmd(sock, "LIST");
      for (const line of listRes) {
        const m = line.match(/^(\d+)\s+/);
        if (m) uidMap.set(parseInt(m[1]!, 10), String(m[1]));
      }
    }

    // POP3 没有稳定可续的全局 UID 窗口，只检查服务器最新 40 个序号。
    const fetchCount = Math.min(total, POP3_FETCH_LIMIT);
    const startIdx = Math.max(1, total - fetchCount + 1);
    const parsed: InboxService.InboxMessageRow[] = [];
    const bounceSeen = new Set<string>();
    let scanned = 0;

    pushProgress(accountId, account.email, INBOX_FETCH_PHASES.SCANNING, 0, fetchCount, 0, 0);

    for (let i = startIdx; i <= total; i++) {
      scanned++;
      pushProgress(accountId, account.email, INBOX_FETCH_PHASES.SCANNING, scanned, fetchCount, parsed.length, 0);
      const uid = uidMap.get(i) || `pop3-${accountId}-${i}`;

      // 去重 + 已删除集过滤
      if (InboxService.isDeleted(`${accountId}|${uid}`)) continue;
      const exist = getDb().select().from(inboxMessages)
        .where(eq(inboxMessages.messageId, uid)).get();
      if (exist) continue;

      const retrRes = await pop3Cmd(sock, `RETR ${i}`);
      const raw = retrRes[0] || "";

      const msg = await parseRawEmail(raw);
      if (!msg) continue;

      // 我方角色：直接收件（to）还是仅被抄送（cc）
      const myEmail = account.email.toLowerCase();
      const myRole = msg.to.some(a => a.toLowerCase() === myEmail) ? "to"
        : msg.cc.some(a => a.toLowerCase() === myEmail) ? "cc" : null;

      const contact = InboxService.matchExternalContact(msg.fromEmail);
      const classification = InboxService.classify(msg.subject, msg.fromEmail, msg.bodyText, !!contact, myRole === "cc");
      if (classification === "bounce") {
        const bkey = `${msg.subject}|${msg.fromEmail}|${msg.date}`;
        if (bounceSeen.has(bkey)) continue;
        bounceSeen.add(bkey);
      }
      const relatedContactIds = InboxService.matchContactIds([...msg.to, ...msg.cc], true);

      const ins = getDb().insert(inboxMessages).values({
        accountId,
        messageId: uid,
        fromEmail: msg.fromEmail,
        fromName: msg.fromName,
        subject: msg.subject,
        bodyPreview: msg.bodyText.slice(0, 500),
        classification,
        to: msg.to.join(", "),
        cc: msg.cc.join(", "),
        myRole,
        matchedContactId: contact?.id || null,
        relatedContactIds,
        receivedAt: msg.date,
      }).run();
      await InboxService.writeBodyForLastInsert(msg.bodyHtml); // 正文落盘文件

      parsed.push({
        id: 0, accountId,
        intent: null,
        messageId: uid,
        fromEmail: msg.fromEmail,
        fromName: msg.fromName,
        subject: msg.subject,
        bodyPreview: msg.bodyText.slice(0, 500),
        classification,
        to: msg.to.join(", "),
        cc: msg.cc.join(", "),
        myRole,
        matchedContactId: contact?.id || null,
        relatedContactIds,
        isRead: 0,
        receivedAt: msg.date,
        createdAt: new Date().toISOString(),
      });
    }

    if (parsed.length > 0) saveDatabase();
    pushProgress(accountId, account.email, INBOX_FETCH_PHASES.SCANNING, scanned, fetchCount, parsed.length, 0);
    sock.write("QUIT\r\n");
    sock.destroy();
    Log.info("inbox.pop3", `${account.email}: ${parsed.length} 封新邮件`);
    return okResult(parsed);
  } catch (err: unknown) {
    try { sock?.destroy(); } catch { /* */ }
    const msg = describeMailError(err, 'POP3');
    Log.error("inbox.pop3", msg, mailErrorDiagnostic(err));
    pushProgress(accountId, account.email, INBOX_FETCH_PHASES.FAILED, 0, 0, 0, 0, msg);
    return failResult(msg);
  }
}

// ── IMAP 抓取（原有逻辑）──

const GHOST_REPAIR_WINDOW_MS = 14 * 86400_000;
const GHOST_REPAIR_MAX_UIDS = 2000;

/** One-time recovery after legacy ghost rows are purged: re-read recent envelopes and store UID ids. */
async function repairMissingMessageIds(client: imapflow.ImapFlow, account: EmailAccountRow): Promise<void> {
  try {
    const since = new Date(Date.now() - GHOST_REPAIR_WINDOW_MS);
    const uids = ((await client.search({ since }, { uid: true })) || []).slice(-GHOST_REPAIR_MAX_UIDS);
    if (!uids.length) return;
    const known = new Set(
      getDb().select({ messageId: inboxMessages.messageId }).from(inboxMessages)
        .where(eq(inboxMessages.accountId, account.id)).all()
        .map(row => row.messageId)
        .filter((value): value is string => !!value),
    );
    const myEmail = account.email.toLowerCase();
    let added = 0;
    for await (const msg of client.fetch(uids, { uid: true, envelope: true, flags: true }, { uid: true })) {
      const env = (msg.envelope as Record<string, unknown> | undefined) ?? {};
      if (env.messageId || !msg.uid) continue;
      const synthetic = `uid:${msg.uid}`;
      if (known.has(synthetic)) continue;
      const from = (env.from as Array<{ address?: string; name?: string }> | undefined)?.[0];
      const toArr = (env.to as Array<{ address?: string }> | undefined) || [];
      const ccArr = (env.cc as Array<{ address?: string }> | undefined) || [];
      const fromEmail = from?.address || "unknown";
      const subject = (env.subject as string) || null;
      if (!from?.address && !subject && !toArr.length && !ccArr.length) continue;
      const toList = toArr.map(item => item.address || "").filter(Boolean).join(", ");
      const ccList = ccArr.map(item => item.address || "").filter(Boolean).join(", ");
      const myRole = toArr.some(item => (item.address || "").toLowerCase() === myEmail) ? "to"
        : ccArr.some(item => (item.address || "").toLowerCase() === myEmail) ? "cc" : null;
      const contact = InboxService.matchExternalContact(fromEmail);
      const classification = InboxService.classify(subject, fromEmail, "", !!contact, myRole === "cc");
      const relatedContactIds = InboxService.matchContactIds([...toArr, ...ccArr].map(item => item.address || "").filter(Boolean), true);
      const seen = (msg.flags as Set<string> | undefined)?.has("\\seen") ?? false;
      getDb().insert(inboxMessages).values({
        accountId: account.id, messageId: synthetic,
        fromEmail, fromName: from?.name || null, subject,
        bodyPreview: "", classification, to: toList, cc: ccList, myRole,
        matchedContactId: contact?.id || null, relatedContactIds,
        isRead: seen ? 1 : 0,
        receivedAt: env.date ? new Date(env.date as string).toISOString() : new Date().toISOString(),
      }).run();
      known.add(synthetic);
      added++;
    }
    if (added) {
      saveDatabase();
      Log.info("inbox.repair", `${account.email}: 补录 ${added} 封无 Message-ID 邮件`);
    }
  } catch (error) {
    // 连接断掉时交给共享连接层换新连接重试；其它失败只记录，不影响本轮抓取。
    if (isImapConnectionLost(error)) throw error;
    Log.warn("inbox.repair", `补录无 Message-ID 邮件失败: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function doImapFetch(accountId: number, repairGhosts = false): Promise<Result<InboxService.InboxMessageRow[]>> {
  const account = getDb().select().from(emailAccounts).where(eq(emailAccounts.id, accountId)).get();
  if (!account) return failResult("账号未找到");
  if (!account.imapHost) return failResult("未配置 IMAP");

  const passRes = getDecryptedPassword(account.id);
  if (!passRes.success) return failResult("账号密码解密失败: " + passRes.error);

  Log.debug("inbox.imap", `连接 ${account.email}`);

  try {
    return await withSharedImapClient(account, passRes.data, "sync", async client => {
    await client.mailboxOpen("INBOX");
    pushProgress(accountId, account.email, INBOX_FETCH_PHASES.SEARCHING, 0, 0, 0, 0, "正在查找最近邮件");
    if (repairGhosts) await repairMissingMessageIds(client, account);

    // 回写程序内标读（\Seen）：校准前先把用户在本程序里点开/标读的邮件同步到服务器，
    // 否则下面的未读校准会按服务器视角把这些行改回未读 —— 已读"复活"的根因。
    try {
      // 每轮最多回写 50 封已读，避免用户批量标读后一次性对服务器发几百条命令。
      const pending = InboxService.listPendingSeen(accountId, 50);
      if (pending.length) {
        let synced = 0;
        for (const p of pending) {
          try {
            const seenUids = (await client.search({ header: { "message-id": p.messageId } }, { uid: true })) || [];
            const su = seenUids[seenUids.length - 1];
            if (su && await client.messageFlagsAdd(String(su), ["\\Seen"], { uid: true })) {
              synced++;
              InboxService.ackPendingSeen(accountId, p.messageId);
            } else {
              InboxService.failPendingSeen(accountId, p.messageId, su ? '服务器拒绝标记已读' : '服务器未找到该邮件');
            }
          } catch (error) {
            InboxService.failPendingSeen(accountId, p.messageId, error instanceof Error ? error.message : String(error));
          }
        }
        if (synced) Log.info("inbox.imap.seen", `${account.email}: 回写 ${synced}/${pending.length} 封程序内已读到服务器`);
      }
    } catch (e) {
      Log.warn("inbox.imap.seen", `\Seen 回写失败（不影响抓取）: ${e instanceof Error ? e.message : String(e)}`);
    }

    const syncWindow = InboxService.inboxSyncWindow(accountId);
    const bootstrap = syncWindow.phase !== 'incremental';
    const since = bootstrap && syncWindow.windowFromAt
      ? new Date(syncWindow.windowFromAt)
      : new Date(Date.now() - (FETCH_DAYS + 1) * 86400_000);
    const before = bootstrap && syncWindow.windowToAt ? new Date(syncWindow.windowToAt) : undefined;
    const uids = (await client.search(before ? { since, before } : { since }, { uid: true })) || [];
    const mailbox = client.mailbox;
    const uidValidity = mailbox ? mailbox.uidValidity.toString() : "";
    const fetchCursor = readImapFetchCursor(accountId);
    const lastUid = fetchCursor.uidValidity === uidValidity ? fetchCursor.lastUid : null;
    const recentUids = syncWindow.phase === 'initial' ? await latestInboxUids(client, INBOX_INITIAL_IMPORT_LIMIT) : [];
    const candidates = bootstrap ? [...new Set([...uids, ...recentUids])].sort((left, right) => left - right) : uids;
    const uidBatch = selectInboxUidBatch(candidates, bootstrap ? syncWindow.cursorUid : lastUid,
      syncWindow.phase === 'initial' ? INBOX_INITIAL_IMPORT_LIMIT : INBOX_IMAP_BATCH_LIMIT);
    const scanUids = uidBatch.batch;
    const remaining = uidBatch.remaining;
    const requiredCount = bootstrap ? Math.max(syncWindow.targetCount, syncWindow.scannedBefore + scanUids.length + remaining) : scanUids.length + remaining;
    if (bootstrap) InboxService.beginInboxSyncBatch(accountId, requiredCount, remaining);
    if (remaining > 0) {
      Log.warn("inbox.imap", `${account.email}: 本轮待扫描 ${scanUids.length} 封，余 ${remaining} 封下轮继续`);
    }
    Log.info("inbox.imap", `${account.email}: ${syncWindow.phase} 窗口共 ${candidates.length} 封，本轮待扫描 ${scanUids.length} 封`);
    if (scanUids.length === 0) {
      if (bootstrap) InboxService.finishInboxSyncBatch(accountId, { cursorUid: syncWindow.cursorUid, scanned: 0, newCount: 0, remaining: 0 });
      return okResult([]);
    }

    // 拉信封（不拉 source，正文懒加载）— 流式处理，逐封插入不阻塞
    const parsed: InboxService.InboxMessageRow[] = [];
    let scanned = 0;
    let inserted = 0;

    pushProgress(accountId, account.email, INBOX_FETCH_PHASES.SCANNING, 0, scanUids.length, 0, remaining, undefined, null, syncWindow.scannedBefore, requiredCount);

    // 一次性载入已存在 messageId → 内存 Set，避免逐封查库（拉全部时关键）
    const existing = new Set(
      getDb().select({ messageId: inboxMessages.messageId })
        .from(inboxMessages)
        .where(eq(inboxMessages.accountId, accountId))
        .all()
        .map(r => r.messageId)
        .filter((x): x is string => !!x)
    );
    // 退信去重：退信服务同一秒批量发多封相同 subject/发件人/时间的退信（messageId 各不相同），只留一封
    const bounceSeen = new Set<string>();
    const bounceUids: number[] = []; // 本轮新增的退信 uid，扫完后复用同一连接批量拉原文
    const stream = client.fetch(scanUids, { uid: true, envelope: true, flags: true }, { uid: true });
    for await (const msg of stream) {
      scanned++;
      // 已读状态跟服务器对齐：抓取时就认 \Seen 标志（此前一律落未读，服务器读过的
      // 邮件在本程序里永远显示未读 ——「1650 封未读」假象的来源之一）
      const seen = (msg.flags as Set<string> | undefined)?.has("\\seen") ?? false;

      // 个别邮件没有 envelope（服务器数据不完整），不能让一封坏邮件打断整轮抓取。
      const env = (msg.envelope as Record<string, unknown> | undefined) ?? {};
      // Servers sometimes omit Message-ID (or the whole envelope). Keep the IMAP UID as a
      // stable locator so lazy body fetch can still find the message by UID.
      const msgId = (env.messageId as string) || (msg.uid ? `uid:${msg.uid}` : null);
      const from = (env.from as Array<{ address?: string; name?: string }>)?.[0];
      const fromEmail = from?.address || "unknown";
      const fromName = from?.name || null;
      const subject = (env.subject as string) || null;
      const date = env.date ? new Date(env.date as string).toISOString() : new Date().toISOString();
      pushProgress(accountId, account.email, INBOX_FETCH_PHASES.SCANNING, scanned, scanUids.length, syncWindow.newBefore + inserted, remaining, undefined, subject, syncWindow.scannedBefore + scanned, requiredCount);

      // 去重 + 已删除集过滤
      if (msgId && InboxService.isDeleted(`${accountId}|${msgId}`)) continue;
      if (msgId && existing.has(msgId)) continue;

      // 我方角色：直接收件（to）还是仅被抄送（cc）
      const toArr = (env.to as Array<{ address?: string }>) || [];
      const ccArr = (env.cc as Array<{ address?: string }>) || [];
      const myEmail = account.email.toLowerCase();
      const myRole = toArr.some(a => (a.address || "").toLowerCase() === myEmail) ? "to"
        : ccArr.some(a => (a.address || "").toLowerCase() === myEmail) ? "cc" : null;
      const ccList = ccArr.map(a => a.address || "").filter(Boolean).join(", ");
      const toList = toArr.map(a => a.address || "").filter(Boolean).join(", ");

      // 元数据阶段：正文留空，正文懒加载时再补（避免每封拉 source 卡顿）
      const contact = InboxService.matchExternalContact(fromEmail);
      const classification = InboxService.classify(subject, fromEmail, "", !!contact, myRole === "cc");
      if (classification === "bounce") {
        const bkey = `${subject}|${fromEmail}|${date}`;
        if (bounceSeen.has(bkey)) continue;
        bounceSeen.add(bkey);
        // 退信必须拉原文才能知道退的是谁（from 是 mailer-daemon），先记 uid，扫完统一批量拉
        if (msg.uid) bounceUids.push(msg.uid);
      }
      const relatedContactIds = InboxService.matchContactIds(
        [...toArr, ...ccArr].map(a => a.address || "").filter(Boolean), true,
      );

      const popIns = getDb().insert(inboxMessages).values({
        accountId, messageId: msgId,
        fromEmail, fromName, subject,
        bodyPreview: "", classification,
        to: toList, cc: ccList, myRole,
        matchedContactId: contact?.id || null,
        relatedContactIds,
        isRead: seen ? 1 : 0,
        receivedAt: date,
      }).run();
      if (msgId) existing.add(msgId);
      inserted++;

      parsed.push({
        id: 0, accountId, intent: null, messageId: msgId,
        fromEmail, fromName, subject,
        bodyPreview: "", classification,
        to: toList, cc: ccList, myRole,
        matchedContactId: contact?.id || null,
        relatedContactIds,
        isRead: seen ? 1 : 0, receivedAt: date,
        createdAt: new Date().toISOString(),
      });

    }

    if (inserted > 0) saveDatabase();
    if (bootstrap) InboxService.finishInboxSyncBatch(accountId, { cursorUid: uidBatch.nextCursor, scanned, newCount: inserted, remaining });
    if (uidValidity && uidBatch.nextCursor !== null) {
      saveImapFetchCursor(accountId, uidValidity, uidBatch.nextCursor);
      saveDatabase();
    }
    pushProgress(
      accountId,
      account.email,
      INBOX_FETCH_PHASES.SCANNING,
      scanned,
      scanUids.length,
      syncWindow.newBefore + inserted,
      remaining,
      remaining > 0 ? `本轮完成，另有 ${remaining} 封将在下次刷新继续` : undefined,
      null,
      syncWindow.scannedBefore + scanned,
      requiredCount,
    );
    Log.info("inbox.imap", `${account.email}: 扫描 ${scanned} 封，新增 ${inserted} 封`);

    // ── 未读校准（治「本地 1650 封未读、服务器一封未读都没有」的假象）──
    // 此前抓取从不读 \Seen 标志，历史邮件在本地一律未读。以服务器为准：
    // SEARCH UNSEEN 只回真未读集（便宜）；本地未读行里不在该集的全部标已读，在集内的标回未读。
    pushProgress(accountId, account.email, INBOX_FETCH_PHASES.CALIBRATING, scanned, scanUids.length, syncWindow.newBefore + inserted, remaining, "正在校准服务器未读状态", null, syncWindow.scannedBefore + scanned, requiredCount);
    try {
      const unseenUids = (await client.search({ seen: false }, { uid: true })) || [];
      const unseenMsgIds = new Set<string>();
      if (unseenUids.length) {
        const ustream = client.fetch(unseenUids, { uid: true, envelope: true }, { uid: true });
        for await (const um of ustream) {
          const mid = (um.envelope as Record<string, unknown> | undefined)?.messageId as string | undefined;
          if (mid) unseenMsgIds.add(mid);
        }
      }
      const accRows = getDb().select({
        id: inboxMessages.id, messageId: inboxMessages.messageId, isRead: inboxMessages.isRead,
      }).from(inboxMessages).where(eq(inboxMessages.accountId, accountId)).all();
      const pendingSeenMessages = InboxService.pendingSeenMessageIds(accountId);
      let markedRead = 0;
      let markedUnread = 0;
      for (const r of accRows) {
        const serverUnseen = !!r.messageId && !pendingSeenMessages.has(r.messageId) && unseenMsgIds.has(r.messageId);
        if (serverUnseen && r.isRead === 0) continue;
        if (!serverUnseen && r.isRead === 1) continue;
        getDb().update(inboxMessages).set({ isRead: serverUnseen ? 0 : 1 })
          .where(eq(inboxMessages.id, r.id)).run();
        if (serverUnseen) markedUnread++; else markedRead++;
      }
      if (markedRead || markedUnread) {
        saveDatabase();
        Log.info("inbox.imap.calibrate", `${account.email}: 未读校准完成（服务器未读 ${unseenUids.length}）→ 标已读 ${markedRead}、标未读 ${markedUnread}`);
      }
    } catch (e) {
      // 连接断掉时上抛给共享连接层重连重试一次，避免把"连接不可用"误记成校准失败。
      if (isImapConnectionLost(e)) throw e;
      Log.warn("inbox.imap.calibrate", `未读校准失败（不影响抓取）: ${e instanceof Error ? e.message : String(e)}`);
    }

    // ── 退信原文补全 ──
    // 元数据阶段只拉了信封，而退信的 from 是 mailer-daemon，被退地址只在原文（含 DSN 段）里。
    // 复用同一个连接批量拉一次 source，当场提取联系人并落正文，省掉事后逐封重连的开销。
    if (bounceUids.length > 0) {
      let matched = 0;
      try {
        const bStream = client.fetch(bounceUids, { uid: true, source: true, envelope: true }, { uid: true });
        for await (const bm of bStream) {
          const bMsgId = ((bm.envelope as Record<string, unknown>)?.messageId as string) || null;
          if (!bMsgId || !bm.source) continue;
          const raw = await parseRawEmail(bm.source as Buffer);
          if (!raw) continue;
          const hit = await InboxService.applyBounceSource(
            bMsgId, accountId, bm.source.toString(),
            raw.bodyHtml || raw.bodyText || "", raw.bodyText || "",
          );
          if (hit) matched++;
        }
        saveDatabase();
        Log.info("inbox.bounce", `${account.email}: 退信 ${bounceUids.length} 封，匹配到联系人 ${matched} 封`);
      } catch (err) {
        Log.warn("inbox.bounce", `退信原文拉取失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return okResult(parsed);
    });
  } catch (err: unknown) {
    const msg = describeMailError(err, 'IMAP');
    Log.error("inbox.imap", `${account.email}: ${msg}${mailErrorDiagnostic(err) ? ` (${mailErrorDiagnostic(err)})` : ''}`, err instanceof Error ? err.stack : undefined);
    pushProgress(accountId, account.email, INBOX_FETCH_PHASES.FAILED, 0, 0, 0, 0, msg);
    return failResult(msg);
  }
}

// ── 存量退信深度补拉 ──

/** 常规抓取只覆盖近 FETCH_DAYS 天，更早的存量退信匹配不到联系人只能靠这个补。
 *  按待补退信的最早日期开窗 search，一个连接内建 messageId→uid 映射再批量拉原文。
 *  限量 + 幂等：补上的下次不再进候选，多跑几次自然补完。 */
export async function backfillBounceDeep(accountId: number, limit = 100): Promise<number> {
  const account = getDb().select().from(emailAccounts).where(eq(emailAccounts.id, accountId)).get();
  if (!account?.imapHost) return 0;
  if (isPop3Port(account.imapPort || 993)) return 0; // POP3 抓取时已有全文，无需补

  const targets = getDb().select({ messageId: inboxMessages.messageId, receivedAt: inboxMessages.receivedAt })
    .from(inboxMessages)
    .where(sql`${inboxMessages.classification} = 'bounce'
               AND ${inboxMessages.matchedContactId} IS NULL
               AND ${inboxMessages.accountId} = ${accountId}
               AND ${inboxMessages.messageId} IS NOT NULL`)
    .orderBy(sql`${inboxMessages.receivedAt} DESC`)
    .limit(limit)
    .all();
  if (targets.length === 0) return 0;

  // 未匹配退信若一直存在，不能每 10 分钟重扫整个历史窗口。
  const lastRun = bounceDeepLastRun.get(accountId) ?? 0;
  if (Date.now() - lastRun < BOUNCE_DEEP_MIN_INTERVAL_MS) return 0;
  bounceDeepLastRun.set(accountId, Date.now());

  const wanted = new Set<string>();
  let earliest = targets[0]!.receivedAt;
  for (const t of targets) {
    if (t.messageId) wanted.add(t.messageId);
    if (t.receivedAt < earliest) earliest = t.receivedAt;
  }

  const passRes = getDecryptedPassword(account.id);
  if (!passRes.success) return 0;

  try {
    return await withSharedImapClient(account, passRes.data, "interactive", async client => {
    await client.mailboxOpen("INBOX");

    const since = new Date(new Date(earliest).getTime() - 86400_000); // 缓冲 1 天防时区差
    const uids = (await client.search({ since }, { uid: true })) || [];
    if (uids.length === 0) return 0;

    // 先只拉信封定位目标（信封很轻，几千封也快），避免把整个窗口的正文都拖下来
    const hitUids: number[] = [];
    for await (const m of client.fetch(uids, { uid: true, envelope: true }, { uid: true })) {
      const mid = ((m.envelope as Record<string, unknown>)?.messageId as string) || null;
      if (mid && wanted.has(mid) && m.uid) hitUids.push(m.uid);
    }
    if (hitUids.length === 0) return 0;

    let matched = 0;
    for await (const bm of client.fetch(hitUids, { uid: true, source: true, envelope: true }, { uid: true })) {
      const mid = ((bm.envelope as Record<string, unknown>)?.messageId as string) || null;
      if (!mid || !bm.source) continue;
      const raw = await parseRawEmail(bm.source as Buffer);
      if (!raw) continue;
      const hit = await InboxService.applyBounceSource(
        mid, accountId, bm.source.toString(),
        raw.bodyHtml || raw.bodyText || "", raw.bodyText || "",
      );
      if (hit) matched++;
    }
    saveDatabase();
    Log.info("inbox.bounceDeep", `${account.email}: 待补 ${targets.length} 封，命中 ${hitUids.length} 封，新匹配 ${matched} 个联系人`);
    return matched;
    });
  } catch (err: unknown) {
    Log.warn("inbox.bounceDeep", `${account.email} 补拉失败: ${describeMailError(err, 'IMAP')}`);
    return 0;
  }
}

// ── 后台 Sent 检测（不阻塞 INBOX 返回）──

export async function detectSent(accountId: number): Promise<number> {
  const account = getDb().select().from(emailAccounts).where(eq(emailAccounts.id, accountId)).get();
  if (!account?.imapHost) { Log.warn("inbox.sent", `跳过: 无IMAP配置`); return 0; }
  const port = account.imapPort || 993;
  if (isPop3Port(port)) { Log.warn("inbox.sent", `跳过: POP3端口`); return 0; }
  const passRes = getDecryptedPassword(account.id);
  if (!passRes.success) { Log.warn("inbox.sent", `跳过: 密码解密失败`); return 0; }
  Log.debug("inbox.sent", `开始检测 ${account.email}`);

  try {
    return await withSharedImapClient(account, passRes.data, "interactive", async client => {
    const sentMailbox = await findSentMailbox(client);
    if (!sentMailbox) { Log.warn("inbox.sent", `${account.email}: 未找到 Sent 文件夹`); return 0; }
    await client.mailboxOpen(sentMailbox);
    // 拉近 FETCH_DAYS 天（+1 天缓冲时区差）
    const since = new Date(Date.now() - (FETCH_DAYS + 1) * 86400_000);
    const sentUids = (await client.search({ since }, { uid: true })) || [];
    Log.info("inbox.sent", `${account.email}: Sent 文件夹「${sentMailbox}」近 ${FETCH_DAYS} 天 ${sentUids.length} 封`);

    // 拉 sent 信封（不拉 source，正文懒加载）
    const existing = new Set(
      getDb().select({ messageId: inboxMessages.messageId })
        .from(inboxMessages)
        .where(eq(inboxMessages.accountId, accountId))
        .all()
        .map(r => r.messageId)
        .filter((x): x is string => !!x)
    );
    type SentCandidate = { uid: number; msgId: string; env: Record<string, unknown> };
    const candidates: SentCandidate[] = [];
    let scanned = 0, added = 0;
    // 先只拉信封定位新邮件，已存在的 60+ 封不再重复下载正文。
    for await (const msg of client.fetch(sentUids, { uid: true, envelope: true }, { uid: true })) {
      scanned++;
      const env = (msg.envelope as Record<string, unknown> | undefined) ?? {};
      const msgId = (env.messageId as string) || null;
      if (!msgId) continue;
      if (InboxService.isDeleted(`${accountId}|${msgId}`)) continue;
      if (existing.has(msgId)) continue;
      candidates.push({ uid: Number(msg.uid), msgId, env });
    }
    if (candidates.length === 0) {
      Log.info("inbox.sent", `${account.email}: 扫描 ${scanned} 封，新增 0 封`);
      return 0;
    }
    const centerMatches = await InboxService.listInboxCenterMatchContacts();
    const centerByEmail = new Map<string, { id: number; email: string; centerReference: { contactId: number; customerId: string } }>();
    if (centerMatches?.success) {
      for (const row of centerMatches.data) {
        const email = String(row.email || '').trim().toLowerCase();
        if (email) centerByEmail.set(email, row);
      }
    }
    const centerScope = InboxService.inboxCenterScope();
    const sourceByUid = new Map<number, Buffer>();
    for await (const msg of client.fetch(candidates.map(item => item.uid), { uid: true, source: true }, { uid: true })) {
      if (msg.source) sourceByUid.set(Number(msg.uid), msg.source as Buffer);
    }
    for (const candidate of candidates) {
      const { msgId, env } = candidate;
      // 额外查数据库防并发 detectSent 重复写入（内存 existing 只在 stream 前查一次）
      const dup = getDb().select({ id: inboxMessages.id })
        .from(inboxMessages)
        .where(and(eq(inboxMessages.messageId, msgId), eq(inboxMessages.accountId, accountId)))
        .get();
      if (dup) continue;
      // 收件人：BCC 邮件的收件人在 bcc 不在 to，to+cc+bcc 全解析
      const toArr = (env.to as Array<{ address?: string; name?: string }>) || [];
      const ccArr = (env.cc as Array<{ address?: string; name?: string }>) || [];
      const bccArr = (env.bcc as Array<{ address?: string; name?: string }>) || [];
      const allRecipients = [...toArr, ...ccArr, ...bccArr].map(a => a.address || "").filter(Boolean);
      if (allRecipients.length === 0) continue;

      const subject = (env.subject as string) || "";
      const recipientsStr = allRecipients.join(", ");

      // 匹配所有联系人（去重），主联系人取第一个
      const matchedIds = new Set<number>();
      for (const email of allRecipients) {
        const c = InboxService.matchExternalContact(email);
        if (c) matchedIds.add(c.id);
      }
      const contactIds = [...matchedIds];
      const primaryContactId = contactIds[0] || null;

      getDb().insert(inboxMessages).values({
        accountId, messageId: msgId,
        fromEmail: account.email, fromName: account.displayName || null, subject,
        bodyPreview: `发给: ${recipientsStr}`, // 元数据占位，正文懒加载时再补
        classification: "sent",
        to: toArr.map(a => a.address || "").filter(Boolean).join(", "),
        cc: ccArr.map(a => a.address || "").filter(Boolean).join(", "),
        matchedContactId: primaryContactId,
        relatedContactIds: contactIds.join(","),
        isRead: 0, receivedAt: env.date ? new Date(env.date as string | Date).toISOString() : new Date().toISOString(),
      }).run();
      // 只为新邮件拉正文，已存在邮件不重复下载。
      const source = sourceByUid.get(candidate.uid);
      if (source) {
        try {
          const raw = await parseRawEmail(source);
          if (raw) {
            await InboxService.writeBodyForLastInsert(raw.bodyHtml || raw.bodyText || "");
            getDb().update(inboxMessages)
              .set({ bodyPreview: raw.bodyText.slice(0, 500) })
              .where(and(eq(inboxMessages.messageId, msgId), eq(inboxMessages.accountId, accountId)))
              .run();
          }
        } catch { /* 单封正文解析失败跳过 */ }
      }
      existing.add(msgId);
      added++;
      // 每个匹配的联系人都写互动记录（BCC 多人全对应）
      for (const cid of contactIds) {
        getDb().insert(interactions).values({
          contactId: cid, type: "sent", direction: "outbound",
          subject, bodyPreview: `已发送至 ${recipientsStr}`,
          messageId: msgId, accountId,
        }).run();
      }
      const signals = manualSentTargets(allRecipients, contactIds, centerByEmail, centerScope);
      if (signals.length) {
        void import("./campaign.service").then(campaign => {
          for (const signal of signals) campaign.onManualSent(signal.contactId, signal.centerReference, signal.centerScope);
        }).catch(error => Log.error("campaign.stoploss", "外部手工发信止损联动失败", error instanceof Error ? error.stack : String(error)));
      }
    }    if (added > 0) { saveDatabase(); }
    Log.info("inbox.sent", `${account.email}: 扫描 ${scanned} 封，新增 ${added} 封`);
    return added;
    });
  } catch (err) {
    Log.warn("inbox.sent", `${account.email} 检测失败: ${describeMailError(err, 'IMAP')}`);
    return 0;
  }
}

// ── 统一抓取入口（自动选择 IMAP/POP3）──

export async function doFetch(accountId: number): Promise<Result<InboxService.InboxMessageRow[]>> {
  const account = getDb().select().from(emailAccounts).where(eq(emailAccounts.id, accountId)).get();
  if (!account) return failResult("账号未找到");
  const purgedGhosts = purgeGhostMessages(accountId);
  const needsRepair = purgedGhosts > 0 || countRecentMissingMessageIds(accountId) > 0;
  const port = account.imapPort || 993;
  if (isPop3Port(port)) return doPop3Fetch(accountId);
  return doImapFetch(accountId, needsRepair);
}

/** Rows captured before the UID fallback have no source id, sender, subject or body: nothing can be recovered. */
function purgeGhostMessages(accountId: number): number {
  try {
    const result = getDb().delete(inboxMessages).where(and(
      eq(inboxMessages.accountId, accountId),
      isNull(inboxMessages.messageId),
      eq(inboxMessages.fromEmail, 'unknown'),
      isNull(inboxMessages.subject),
      eq(inboxMessages.bodyPreview, ''),
    )).run();
    if (result.changes) {
      saveDatabase();
      Log.info('inbox.ghost', `${accountId}: 清理 ${result.changes} 条无来源空邮件`);
    }
    return Number(result.changes) || 0;
  } catch (error) {
    Log.warn('inbox.ghost', `清理空邮件失败: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}

/** Rows without any server id cannot be body-fetched; only recent ones can still be repaired by UID scan. */
function countRecentMissingMessageIds(accountId: number): number {
  try {
    const row = getRawDb().prepare(`SELECT COUNT(*) AS n FROM inbox_messages
      WHERE account_id=? AND message_id IS NULL AND received_at>=?`)
      .get(accountId, new Date(Date.now() - GHOST_REPAIR_WINDOW_MS).toISOString()) as { n: number } | undefined;
    return Number(row?.n) || 0;
  } catch (error) {
    Log.warn('inbox.repair', `统计缺失邮件编号失败: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}

// ── 进度推送：回调由 transport 层注入（service 不直接依赖 electron）──

let _pushToRenderer: ((channel: string, data: unknown) => void) | null = null;

/** 由 transport 层注入推送回调（代替原 createPushFn 的 BrowserWindow 直接引用） */
export function setNetPushFn(fn: (channel: string, data: unknown) => void): void {
  _pushToRenderer = fn;
}

function pushProgress(
  accountId: number,
  email: string | undefined,
  phase: InboxFetchPhase,
  scanned: number,
  total: number,
  newCount: number,
  remaining: number,
  message?: string,
  currentSubject?: string | null,
  processedCount?: number,
  requiredCount?: number,
): void {
  try {
    _pushToRenderer?.("inbox:fetchProgress", { accountId, email, phase, scanned, total, newCount, remaining, message, currentSubject, processedCount, requiredCount });
  } catch { /* 进度推送失败不影响邮件抓取 */ }
}

function readImapFetchCursor(accountId: number): { uidValidity: string | null; lastUid: number | null } {
  const row = getRawDb().prepare(
    "SELECT imap_fetch_uid_validity AS uidValidity, imap_fetch_last_uid AS lastUid FROM email_accounts WHERE id = ?",
  ).get(accountId) as { uidValidity?: string | null; lastUid?: number | null } | undefined;
  return { uidValidity: row?.uidValidity ?? null, lastUid: row?.lastUid ?? null };
}

async function latestInboxUids(client: imapflow.ImapFlow, limit: number): Promise<number[]> {
  const mailbox = client.mailbox;
  if (!mailbox || mailbox.exists <= 0) return [];
  const firstSequence = Math.max(1, mailbox.exists - limit + 1);
  const uids: number[] = [];
  const stream = client.fetch(`${firstSequence}:*`, { uid: true }, { uid: false });
  for await (const message of stream) {
    if (typeof message.uid === "number") uids.push(message.uid);
  }
  return [...new Set(uids)].sort((left, right) => left - right);
}

function saveImapFetchCursor(accountId: number, uidValidity: string, lastUid: number): void {
  getRawDb().prepare(
    "UPDATE email_accounts SET imap_fetch_uid_validity = ?, imap_fetch_last_uid = ? WHERE id = ?",
  ).run(uidValidity, lastUid, accountId);
}

// 定位 Sent 文件夹：优先 specialUse=\Sent 标记，兜底常见名字（阿里邮箱中文名「已发送」）
async function findSentMailbox(client: imapflow.ImapFlow): Promise<string | null> {
  try {
    const list = await client.list();
    for (const m of list) {
      const su = ((m as { specialUse?: string }).specialUse || "");
      if (su.includes("\\Sent")) return m.path;
    }
    const names = ["Sent", "Sent Items", "Sent Mail", "Gesendet", "Enviados", "已发送", "已发送邮件"];
    for (const m of list) {
      if (names.includes(m.name) || names.includes(m.path)) return m.path;
    }
  } catch { /* list 失败 → 返回 null */ }
  return null;
}

const normalizeBodySubject = (value: string): string => value
  .replace(/^\s*((re|fw|fwd|回复|转发)\s*[:：]\s*)+/gi, '')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();
const compactBodySubject = (value: string): string => normalizeBodySubject(value).replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');

type ImapLane = "sync" | "interactive";
interface SharedImapEntry { client: imapflow.ImapFlow; lane: ImapLane; lastUsed: number; tail: Promise<unknown>; keepalive: ReturnType<typeof setInterval> }
const SHARED_IMAP_IDLE_MS = 10 * 60_000;
const SHARED_IMAP_KEEPALIVE_MS = 2 * 60_000;
/**
 * 阿里云企业邮箱的 IMAP IDLE 约 5 分钟就会被服务器断开（help.aliyun.com/document_detail/2857286）。
 * imapflow 的 maxIdleTime 默认是 false，IDLE 会一直挂着等服务器断，客户端要到 socketTimeout
 * 才发现，中间这段时间所有命令都抛 "Connection not available"。提前 1 分钟退出 IDLE 再重进。
 */
const IMAP_SERVER_IDLE_LIMIT_MS = 5 * 60_000;
const IMAP_MAX_IDLE_MS = IMAP_SERVER_IDLE_LIMIT_MS - 60_000;
/** 半开/已断连接导致的失败，换条连接就能好，不算业务错误。 */
const IMAP_CONNECTION_LOST = /connection not available|connection closed|not connected|already closed|econnreset|epipe|socket timeout|unexpected close|socket closed/i;

export function isImapConnectionLost(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return IMAP_CONNECTION_LOST.test(message);
}
const IDLE_FETCH_DEBOUNCE_MS = 3_000;
const sharedImapClients = new Map<string, SharedImapEntry>();
let sharedImapSweep: ReturnType<typeof setInterval> | null = null;
const idleFetchTimers = new Map<number, ReturnType<typeof setTimeout>>();
const idleFetching = new Set<number>();
const laneKey = (accountId: number, lane: ImapLane): string => `${accountId}:${lane}`;

/** Foxmail 式推送：IDLE 收到 EXISTS 后去抖抓取；轮询只做兜底。 */
function scheduleIdleFetch(accountId: number): void {
  if (idleFetching.has(accountId)) return;
  const pending = idleFetchTimers.get(accountId);
  if (pending) clearTimeout(pending);
  const timer = setTimeout(() => {
    idleFetchTimers.delete(accountId);
    if (idleFetching.has(accountId)) return;
    idleFetching.add(accountId);
    Log.info("inbox.idle", `新邮件推送，开始抓取账号 ${accountId}`);
    void InboxService.fetchInbox(accountId)
      .catch(error => Log.warn("inbox.idle", `推送抓取失败: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => idleFetching.delete(accountId));
  }, IDLE_FETCH_DEBOUNCE_MS);
  idleFetchTimers.set(accountId, timer);
}

function stopSharedImapSweepIfEmpty(): void {
  if (sharedImapClients.size > 0 || !sharedImapSweep) return;
  clearInterval(sharedImapSweep);
  sharedImapSweep = null;
}

async function dropSharedImap(key: string, expectedClient?: imapflow.ImapFlow): Promise<void> {
  const entry = sharedImapClients.get(key);
  if (!entry) return;
  // 旧连接迟到的 error/close 不能误删同一 lane 上刚重建的新连接。
  if (expectedClient && entry.client !== expectedClient) return;
  sharedImapClients.delete(key);
  clearInterval(entry.keepalive);
  try { await entry.client.logout(); } catch { /* socket 已失效时 logout 必然失败，属预期，绝不能再次抛出 */ }
  stopSharedImapSweepIfEmpty();
}

/**
 * imapflow 的 socket 超时是以 EventEmitter error 事件抛出的；没有监听就会变成未捕获异常。
 * 这里只做日志与清理，任何异常都不再向外抛。
 */
export function attachImapGuards(
  key: string,
  client: imapflow.ImapFlow,
  label: string,
  onDrop: (key: string) => void | Promise<void>,
): void {
  const drop = (): void => {
    try {
      void Promise.resolve(onDrop(key)).catch(error => {
        Log.warn("inbox.imap", `${label} IMAP 连接清理失败: ${error instanceof Error ? error.message : String(error)}`);
      });
    } catch (error) {
      Log.warn("inbox.imap", `${label} IMAP 连接清理失败: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  client.on("error", (error: Error) => {
    Log.warn("inbox.imap", `${label} IMAP 连接错误: ${error instanceof Error ? error.message : String(error)}`);
    drop();
  });
  client.on("close", () => {
    Log.info("inbox.imap", `${label} IMAP 连接已关闭`);
    drop();
  });
}

export async function closeSharedImapClients(): Promise<void> {
  await Promise.all([...sharedImapClients.keys()].map(key => dropSharedImap(key)));
}

/**
 * 每个账号两条常驻连接：sync 负责批量抓取，interactive 负责正文/已发送/退信补拉。
 * 同一 lane 内串行执行，绝不按单封邮件重新登录；空闲 10 分钟自动断开。
 * 连接在任务中途失效（服务器断开 IDLE、网络抖动）时换新连接重试一次；各 lane 的操作按
 * messageId/UID 去重，重复执行不会重复入库。
 */
export async function withSharedImapClient<T>(account: EmailAccountRow, pass: string, lane: ImapLane, run: (client: imapflow.ImapFlow) => Promise<T>): Promise<T> {
  try {
    return await runOnImapLane(account, pass, lane, run);
  } catch (error) {
    if (!isImapConnectionLost(error)) throw error;
    Log.info("inbox.imap", `${account.email} ${lane} 连接不可用，换新连接重试一次`);
    await dropSharedImap(laneKey(account.id, lane));
    return await runOnImapLane(account, pass, lane, run);
  }
}

async function runOnImapLane<T>(account: EmailAccountRow, pass: string, lane: ImapLane, run: (client: imapflow.ImapFlow) => Promise<T>): Promise<T> {
  const key = laneKey(account.id, lane);
  let entry = sharedImapClients.get(key);
  if (entry && !entry.client.usable) {
    await dropSharedImap(key);
    entry = undefined;
  }
  if (!entry) {
    const client = new imapflow.ImapFlow({
      host: account.imapHost!, port: account.imapPort || 993,
      secure: (account.imapPort || 993) === 993,
      auth: { user: account.email, pass },
      logger: false,
      greetingTimeout: 15_000, connectionTimeout: 15_000,
      socketTimeout: lane === "sync" ? 10 * 60_000 : 60_000,
      maxIdleTime: IMAP_MAX_IDLE_MS,
      disableAutoIdle: lane !== "sync",
    });
    attachImapGuards(key, client, account.email, () => dropSharedImap(key, client));
    await client.connect();
    if (lane === "sync") {
      client.on("exists", (data: { path?: string }) => {
        if (data?.path && data.path !== "INBOX") return;
        scheduleIdleFetch(account.id);
      });
      Log.info("inbox.idle", `${account.email} IMAP IDLE 已启用`);
    }
    const keepalive = setInterval(() => {
      const current = sharedImapClients.get(key);
      if (!current) return;
      if (!current.client.usable) { void dropSharedImap(key); return; }
      if (current.client.idling) return; // IDLE 本身就在保活
      void current.client.noop().catch(() => dropSharedImap(key));
    }, SHARED_IMAP_KEEPALIVE_MS);
    entry = { client, lane, lastUsed: Date.now(), tail: Promise.resolve(), keepalive };
    sharedImapClients.set(key, entry);
    if (!sharedImapSweep) {
      sharedImapSweep = setInterval(() => {
        const now = Date.now();
        for (const [id, value] of sharedImapClients) {
          if (value.lane === "sync" && value.client.idling) { value.lastUsed = now; continue; }
          if (now - value.lastUsed > SHARED_IMAP_IDLE_MS) void dropSharedImap(id);
        }
      }, 60_000);
    }
  }
  const current = entry;
  const task = current.tail.then(async () => {
    current.lastUsed = Date.now();
    const result = await run(current.client);
    current.lastUsed = Date.now();
    return result;
  });
  current.tail = task.then(() => undefined, () => undefined);
  try { return await task; }
  catch (error) {
    if (!current.client.usable) await dropSharedImap(key);
    throw error;
  }
}
/** Message-ID is often absent; ingest stores `uid:<n>` so body fetch can jump straight to the IMAP UID. */
export function bodyUidLocator(messageId: string | null): number | null {
  const match = /^uid:(\d+)$/.exec(messageId ?? '');
  const uid = match ? Number(match[1]) : Number.NaN;
  return Number.isSafeInteger(uid) && uid > 0 ? uid : null;
}

export function pickBodyFallbackUid(
  candidates: ReadonlyArray<{ uid: number; date: string; fromEmail?: string }>,
  targetAt: number,
  targetFrom?: string | null,
): number | null {
  if (!Number.isFinite(targetAt)) return null;
  const expectedFrom = String(targetFrom || '').toLowerCase();
  let best: { uid: number; delta: number } | null = null;
  let secondDelta = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const at = Date.parse(candidate.date);
    if (!Number.isFinite(at)) continue;
    const from = String(candidate.fromEmail || '').toLowerCase();
    if (expectedFrom && expectedFrom !== 'unknown' && from && from !== expectedFrom) continue;
    const delta = Math.abs(at - targetAt);
    if (!best || delta < best.delta) {
      secondDelta = best?.delta ?? secondDelta;
      best = { uid: candidate.uid, delta };
    } else if (delta < secondDelta) {
      secondDelta = delta;
    }
  }
  return best && best.delta <= BODY_FALLBACK_MAX_DELTA_MS && secondDelta - best.delta > 1_000 ? best.uid : null;
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function embedInlineCidImages(
  client: imapflow.ImapFlow,
  uid: number,
  html: string,
  parts: readonly InlineImagePart[],
): Promise<string> {
  if (!parts.length || !/cid:/i.test(html)) return html;
  const byId = new Map(parts.map(part => [part.contentId.toLowerCase(), part]));
  const cids = [...new Set([...html.matchAll(/cid:([^"'\s)>]+)/gi)].map(match => match[1]!.toLowerCase()))];
  let budget = INLINE_IMAGE_BUDGET_BYTES;
  let output = html;
  for (const cid of cids) {
    const part = byId.get(cid);
    if (!part || budget <= 0) continue;
    try {
      const downloaded = await client.download(String(uid), part.part, {
        uid: true,
        maxBytes: Math.max(1, Math.min(budget, INLINE_IMAGE_MAX_BYTES)),
        chunkSize: TEXT_PART_CHUNK_BYTES,
      });
      if (!downloaded.content) continue;
      const chunks: Buffer[] = [];
      for await (const chunk of downloaded.content) chunks.push(Buffer.from(chunk));
      const image = Buffer.concat(chunks);
      if (!image.length || image.length > budget) continue;
      const dataUrl = `data:${part.type};base64,${image.toString('base64')}`;
      output = output.replace(new RegExp(`cid:${escapeRegExp(part.contentId)}`, 'gi'), dataUrl);
      budget -= image.length;
    } catch (error) {
      Log.debug('inbox.body.image', `内嵌图片读取失败 cid=${cid}（${error instanceof Error ? error.message : '?'}）`);
    }
  }
  return output;
}

export function decodeDownloadedTextPart(candidate: TextPartCandidate, data: Buffer): { bodyText: string; bodyHtml: string } {
  const utf8 = data.toString('utf8');
  const charset = candidate.charset?.trim().replace(/^["']|["']$/g, '');
  let decoded = utf8;
  // imapflow normally converts text parts to UTF-8. Some legacy servers bypass that
  // conversion; replacement characters reveal raw charset bytes that need one fallback decode.
  if (utf8.includes('\uFFFD') && charset && !/^utf-?8$/i.test(charset)) {
    try {
      decoded = new TextDecoder(charset).decode(data);
    } catch (error) {
      Log.warn('inbox.body.charset', `不支持的邮件字符集 ${charset}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return candidate.type === 'text/html'
    ? { bodyText: '', bodyHtml: decoded }
    : { bodyText: decoded, bodyHtml: `<pre>${escapeHtmlText(decoded)}</pre>` };
}

async function downloadTextPart(
  client: imapflow.ImapFlow, uid: number, candidate: TextPartCandidate, inlineParts: readonly InlineImagePart[] = [],
): Promise<{ bodyText: string; bodyHtml: string } | null> {
  const downloaded = await client.download(String(uid), candidate.part, {
    uid: true, maxBytes: MAX_TEXT_PART_BYTES, chunkSize: TEXT_PART_CHUNK_BYTES,
  });
  if (!downloaded.content) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of downloaded.content) chunks.push(Buffer.from(chunk));
  if (!chunks.length) return null;
  // imapflow.download already decodes transfer encoding and converts text parts to UTF-8.
  // Do not wrap it with the original MIME headers or simpleParser will decode it a second time.
  const decoded = decodeDownloadedTextPart(candidate, Buffer.concat(chunks));
  const bodyText = decoded.bodyText;
  const bodyHtml = candidate.type === 'text/html'
    ? await embedInlineCidImages(client, uid, decoded.bodyHtml, inlineParts)
    : decoded.bodyHtml;
  return bodyHtml || bodyText ? { bodyText, bodyHtml } : null;
}

async function fetchBodyViaClient(client: imapflow.ImapFlow, account: EmailAccountRow, messageId: string | null, fallback?: { id?: number; subject?: string | null; receivedAt?: string | null; fromEmail?: string | null }, options?: InboxService.BodyFetchOptions): Promise<Result<string>> {
  // 关键：search 默认返回 sequence number，必须 { uid: true } 返回 UID，否则 fetch(uid) 会拉到错误的邮件
  const locatedUid = bodyUidLocator(messageId);
  let uids = locatedUid ? [locatedUid] : messageId ? await client.search({ header: { "message-id": messageId } }, { uid: true }) : [];
  if ((!uids || uids.length === 0) && fallback?.subject) {
    // 少数邮件没有 Message-ID（或服务器不索引该头），退回按主题 + 收信时间窗口查找。
    const around = fallback.receivedAt ? new Date(fallback.receivedAt) : null;
    const valid = around && !Number.isNaN(around.getTime());
    const since = valid ? new Date(around.getTime() - 2 * 86400_000) : new Date(Date.now() - 7 * 86400_000);
    const before = valid ? new Date(around.getTime() + 2 * 86400_000) : undefined;
    uids = await client.search({ subject: fallback.subject, since, ...(before ? { before } : {}) }, { uid: true });
    if ((!uids || uids.length === 0)) {
      // 部分邮箱不索引 SUBJECT 搜索：按时间范围列 UID，再拉信封逐封比对主题/发件人。
      const all = ((await client.search({ since, ...(before ? { before } : {}) }, { uid: true })) || []).slice(-500);
      const targetSubject = normalizeBodySubject(fallback.subject);
      const targetCompact = compactBodySubject(fallback.subject);
      const targetFrom = (fallback.fromEmail || '').toLowerCase();
      const targetAt = fallback.receivedAt ? Date.parse(fallback.receivedAt) : NaN;
      let best: { uid: number; delta: number } | null = null;
      if (all.length) {
        const scan = client.fetch(all, { uid: true, envelope: true }, { uid: true });
        for await (const msg of scan) {
          const env = (msg.envelope as Record<string, unknown> | undefined) ?? {};
          const rawSubject = String(env.subject ?? '');
          const compact = compactBodySubject(rawSubject);
          const subjectMatches = normalizeBodySubject(rawSubject) === targetSubject
            || (compact.length >= 8 && targetCompact.length >= 8 && (compact.includes(targetCompact) || targetCompact.includes(compact)));
          if (!subjectMatches) continue;
          const from = String((env.from as Array<{ address?: string }> | undefined)?.[0]?.address ?? '').toLowerCase();
          if (targetFrom && from && from !== targetFrom) continue;
          const at = env.date ? Date.parse(String(env.date)) : NaN;
          const delta = Number.isFinite(targetAt) && Number.isFinite(at) ? Math.abs(at - targetAt) : 0;
          if (!best || delta < best.delta) best = { uid: Number(msg.uid), delta };
        }
      }
      Log.info("inbox.body.scan", `${account.email}: 窗口 ${all.length} 封按主题回查，${best ? `命中 uid=${best.uid}` : "未命中"} ${fallback.subject}`);
      if (best) uids = [best.uid];
    }
  }
  if ((!uids || uids.length === 0) && !messageId && fallback?.receivedAt) {
    const targetAt = Date.parse(fallback.receivedAt);
    if (Number.isFinite(targetAt)) {
      const since = new Date(targetAt - 24 * 60 * 60_000);
      const before = new Date(targetAt + 24 * 60 * 60_000);
      const all = ((await client.search({ since, before }, { uid: true })) || []).slice(-500);
      const targetFrom = (fallback.fromEmail || '').toLowerCase();
      const candidates: Array<{ uid: number; date: string; fromEmail?: string }> = [];
      if (all.length) {
        const scan = client.fetch(all, { uid: true, envelope: true }, { uid: true });
        for await (const msg of scan) {
          const env = (msg.envelope as Record<string, unknown> | undefined) ?? {};
          const from = String((env.from as Array<{ address?: string }> | undefined)?.[0]?.address ?? '').toLowerCase();
          const date = env.date ? String(env.date) : '';
          if (date) candidates.push({ uid: Number(msg.uid), date, fromEmail: from });
        }
      }
      const picked = pickBodyFallbackUid(candidates, targetAt, targetFrom);
      if (picked) {
        uids = [picked];
        Log.info('inbox.body.fallback', `${account.email}: 无主题/无 Message-ID，按时间命中 uid=${picked}`);
      }
    }
  }
  if (!uids || uids.length === 0) {
    if (!messageId && !fallback?.subject) return failResult("这封邮件没有服务器编号和主题，无法定位正文（抓取异常），建议删除后重新拉取");
    return failResult("服务器未找到该邮件正文（已按主题和时间回查）");
  }
  const uid = uids[uids.length - 1]!;

  let bodyHtml = "";
  let bodyText = "";
  let sourceForMatch = "";
  let betterSubject: string | null = null;
  let betterFrom: string | null = null;
  let betterFromName: string | null = null;
  try {
    const info = await client.fetchOne(String(uid), { uid: true, bodyStructure: true, envelope: true }, { uid: true });
    if (info && info.envelope) {
      const envSubject = String(info.envelope.subject || "").trim();
      const envFrom = info.envelope.from?.[0];
      if (!fallback?.subject && envSubject) betterSubject = envSubject;
      if (fallback?.fromEmail === "unknown" && envFrom?.address) {
        betterFrom = envFrom.address;
        betterFromName = envFrom.name || null;
      }
    }
    const part = info ? preferredTextPart(info.bodyStructure) : null;
    const inlineParts = info ? inlineImageParts(info.bodyStructure) : [];
    if (part?.size && part.size > MAX_TEXT_PART_BYTES) {
      if (options?.prefetch) return failResult("正文文本段超过后台预取上限，跳过");
    } else if (part) {
      const downloaded = await downloadTextPart(client, uid, part, inlineParts);
      if (downloaded) {
        bodyHtml = downloaded.bodyHtml;
        bodyText = downloaded.bodyText;
      }
    }
  } catch (error) {
    Log.warn("inbox.body.part", `${account.email} 文本段读取失败，回退整封: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!bodyHtml && !bodyText) {
    if (options?.prefetch) return failResult("该邮件缺少可直接读取的文本段，跳过整封后台预取");
    const stream = client.fetch(String(uid), { uid: true, source: true }, { uid: true });
    for await (const msg of stream) {
      const raw = await parseRawEmail(msg.source as Buffer);
      if (!raw) return failResult("正文解析失败");
      bodyHtml = raw.bodyHtml;
      bodyText = raw.bodyText;
      sourceForMatch = msg.source?.toString() || "";
      if (!betterSubject && !fallback?.subject && raw.subject && raw.subject !== "(无主题)") betterSubject = raw.subject;
      if (!betterFrom && fallback?.fromEmail === "unknown" && raw.fromEmail) betterFrom = raw.fromEmail;
      betterFromName = betterFrom ? raw.fromName : betterFromName;
    }
  }
  if (!bodyHtml && !bodyText) return failResult("未拉取到正文");
  const html = bodyHtml || bodyText;
  const plainText = bodyText || InboxService.htmlToText(html);
  const target = getDb().select({
    id: inboxMessages.id, messageId: inboxMessages.messageId, subject: inboxMessages.subject,
    fromEmail: inboxMessages.fromEmail, classification: inboxMessages.classification,
    matchedContactId: inboxMessages.matchedContactId, myRole: inboxMessages.myRole,
  }).from(inboxMessages)
    .where(fallback?.id
      ? and(eq(inboxMessages.id, fallback.id), eq(inboxMessages.accountId, account.id))
      : and(eq(inboxMessages.messageId, messageId ?? ""), eq(inboxMessages.accountId, account.id)))
    .get();
  if (target) {
    await InboxService.writeBodyFile(target.id, html);
    const reClass = target.classification !== "sent"
      ? InboxService.classify(target.subject, target.fromEmail, plainText, !!target.matchedContactId, target.myRole === "cc")
      : target.classification;
    let matchedId = target.matchedContactId;
    if (matchedId == null) matchedId = InboxService.extractBouncedContact(`${sourceForMatch}\n${plainText}\n${html}`);
    const betterSubjectFromTarget = target.subject ? null : betterSubject;
    const betterFromFromTarget = target.fromEmail === "unknown" ? betterFrom : null;
    getDb().update(inboxMessages)
      .set({
        bodyPreview: plainText.slice(0, 500),
        ...(!target.messageId ? { messageId: `uid:${uid}` } : {}),
        ...(betterSubjectFromTarget ? { subject: betterSubjectFromTarget } : {}),
        ...(betterFromFromTarget ? { fromEmail: betterFromFromTarget, fromName: betterFromName } : {}),
        ...(reClass !== target.classification ? { classification: reClass } : {}),
        ...(matchedId != null && matchedId !== target.matchedContactId ? { matchedContactId: matchedId } : {}),
      })
      .where(eq(inboxMessages.id, target.id))
      .run();
    saveDatabase();
  }
  return okResult(html);
}

export async function fetchBody(accountId: number, messageId: string | null, classification?: string | null, fallback?: { id?: number; subject?: string | null; receivedAt?: string | null; fromEmail?: string | null }, options?: InboxService.BodyFetchOptions): Promise<Result<string>> {
  const account = getDb().select().from(emailAccounts).where(eq(emailAccounts.id, accountId)).get();
  if (!account?.imapHost) return failResult("未配置 IMAP");
  if (isPop3Port(account.imapPort || 993)) return failResult("POP3 不支持按需拉取正文");
  const passRes = getDecryptedPassword(account.id);
  if (!passRes.success) return failResult("密码解密失败: " + passRes.error);

  try {
    if (classification === "sent") {
      return await withSharedImapClient(account, passRes.data, "interactive", async client => {
        const mailbox = (await findSentMailbox(client)) || "INBOX";
        await client.mailboxOpen(mailbox);
        return fetchBodyViaClient(client, account, messageId, fallback, options);
      });
    }
    return await withSharedImapClient(account, passRes.data, "interactive", async client => {
      await client.mailboxOpen("INBOX");
      return fetchBodyViaClient(client, account, messageId, fallback, options);
    });
  } catch (err: unknown) {
    const msg = describeMailError(err, 'IMAP');
    Log.warn("inbox.body", `${account.email} 正文拉取失败: ${msg}`);
    return failResult(msg);
  }
}
