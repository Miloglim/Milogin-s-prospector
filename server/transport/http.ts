import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { API_ROUTES, HTTP_STATUS, type OnlineConfig, type LoginGate } from "../core/auth";
import { success, failure, type Result, type LogSink } from "../core/crm";
import type { AuthService } from "../services/auth";

const MILLISECONDS_PER_SECOND = 1000;
const ACTUATOR_INFO_PATH = "/actuator/info";
const ACTUATOR_PROMETHEUS_PATH = "/actuator/prometheus";
const CENTER_VERSION_HEADER = "X-Center-Version";
const UNKNOWN_VERSION = "unknown";
const LOG_FIELD_LIMIT = 120;
const PROMETHEUS_BODY = [
  "# HELP prospector_center_up Whether the Prospector center process is serving requests.",
  "# TYPE prospector_center_up gauge",
  "prospector_center_up 1",
  "",
].join("\n");

function centerVersion() {
  return process.env.CODE_VERSION || process.env.IMAGE_TAG || UNKNOWN_VERSION;
}

function loggable(value: string | undefined) {
  return (value ?? "").slice(0, LOG_FIELD_LIMIT).replace(/[^\x20-\x7e]/g, "?");
}

async function navigatorPartnerKey(service: AuthService, config: OnlineConfig, token: string): Promise<Result<{secret:string}>> {
  const access = await service.navigatorAccess(token);
  if (!access.ok) return access;
  try {
    const response = await fetch(`${config.navigator_url.replace(/\/$/,'')}/api/prospector/partner-key`, {
      method: 'POST', headers: { Accept:'application/json', Authorization:`Bearer ${token}` },
      signal: AbortSignal.timeout(config.request_timeout_seconds*MILLISECONDS_PER_SECOND),
    });
    const payload = await response.json().catch(() => null) as {ok?:boolean;data?:{secret?:unknown};error?:string}|null;
    const secret = typeof payload?.data?.secret === 'string' ? payload.data.secret : '';
    if (response.ok && payload?.ok === true && secret.startsWith('nav_sec_')) return success({ secret });
    if (response.status === 401) return failure('UNAUTHORIZED','中心登录状态无效');
    if (response.status === 403) return failure('FORBIDDEN',payload?.error || '当前账号没有 Navigator 接口权限');
    return failure('UNAVAILABLE',payload?.error || 'Navigator 接口凭证获取失败');
  } catch {
    return failure('UNAVAILABLE','Navigator 服务暂不可用');
  }
}

function operationalHeaders(contentType: string) {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    [CENTER_VERSION_HEADER]: centerVersion(),
    "Connection": "close",
  };
}

async function sendActuatorInfo(response: ServerResponse, service: AuthService, head: boolean) {
  if (head) {
    response.writeHead(HTTP_STATUS.OK, operationalHeaders("application/json; charset=utf-8"));
    response.end();
    return;
  }
  const readiness = await service.ready();
  const status = readiness.ok ? HTTP_STATUS.OK : HTTP_STATUS[readiness.error.code];
  const payload = readiness.ok ? { status: "UP", version: centerVersion() } : readiness;
  response.writeHead(status, operationalHeaders("application/json; charset=utf-8"));
  response.end(JSON.stringify(payload));
}

function sendPrometheus(response: ServerResponse) {
  response.writeHead(HTTP_STATUS.OK, operationalHeaders("text/plain; version=0.0.4; charset=utf-8"));
  response.end(PROMETHEUS_BODY);
}

export function send(response: ServerResponse, result: Result<unknown>) {
  if(response.destroyed || response.writableEnded) return;
  response.writeHead(result.ok ? HTTP_STATUS.OK : HTTP_STATUS[result.error.code], {
    "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store",
    "X-Content-Type-Options":"nosniff", [CENTER_VERSION_HEADER]: centerVersion(), "Connection":"close",
  });
  response.end(JSON.stringify(result));
}
export async function body(request: IncomingMessage, maximum: number): Promise<Result<unknown>> {
  if(request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") return failure("INVALID_INPUT","需要 JSON 请求");
  const declared = Number(request.headers["content-length"] ?? 0);
  if(!Number.isSafeInteger(declared) || declared<0) return failure("INVALID_INPUT","请求长度无效");
  return new Promise(resolve => {
    const chunks: Buffer[] = []; let size = 0, finished = false, exceeded = declared>maximum;
    const finish = (result: Result<unknown>) => { if(!finished) { finished=true; resolve(result); } };
    request.on("data", (chunk: Buffer) => {
      if(finished || exceeded) return;
      size+=chunk.length;
      if(size>maximum) { exceeded=true; chunks.length=0; }
      else chunks.push(chunk);
    });
    request.on("end", () => {
      if(finished) return;
      // Discard excess data until the upload ends, within the server request timeout.
      // Closing while the client is still writing can reset the socket before it reads 413.
      if(exceeded) { finish(failure("PAYLOAD_TOO_LARGE","请求体超限")); return; }
      try { finish(success(JSON.parse(Buffer.concat(chunks).toString("utf8")))); }
      catch { finish(failure("INVALID_INPUT","JSON 格式无效")); } // no submitted body in logs
    });
    request.on("error", () => finish(failure("INVALID_INPUT","请求中断")));
    request.on("aborted", () => finish(failure("INVALID_INPUT","请求中断")));
  });
}
export type BrowserHandler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;
export function createOnlineServer(service: AuthService, gate: LoginGate, config: OnlineConfig, log: LogSink, instanceId = "integration", browser?: BrowserHandler, crm?: BrowserHandler, desktop?: BrowserHandler) {
  const dispatch = async (request: IncomingMessage, response: ServerResponse) => {
    const path = request.url ?? "", method = request.method;
    if(process.env.PROSPECTOR_CENTER_HTTP_LOG === "1") log.write("INFO","identity.http",`请求 ${loggable(method)} ${loggable(path)} host=${loggable(request.headers.host)} remote=${loggable(request.socket.remoteAddress)} ua=${loggable(request.headers["user-agent"])} version=${centerVersion()}`);
    if((method === "GET" || method === "HEAD") && path === ACTUATOR_INFO_PATH) { await sendActuatorInfo(response,service,method === "HEAD"); return; }
    if((method === "GET" || method === "HEAD") && path === API_ROUTES.live) { send(response,success({status:"live",instanceId,pid:process.pid,version:centerVersion()})); return; }
    if((method === "GET" || method === "HEAD") && path === API_ROUTES.ready) { send(response,await service.ready()); return; }
    const localHost = `${request.socket.localAddress}:${request.socket.localPort}`;
    const publicHost = config.public_origin ? new URL(config.public_origin).host : "";
    if(!config.allow_any_host && request.headers.host !== localHost && (!publicHost || request.headers.host !== publicHost)) {
      log.write("WARN","identity.http",`拒绝 Host host=${loggable(request.headers.host)} url=${loggable(path)} remote=${loggable(request.socket.remoteAddress)} expected=${loggable(publicHost || localHost)} version=${centerVersion()}`);
      send(response,failure("FORBIDDEN","服务 Host 无效"));
      return;
    }
    if(browser && (path.startsWith('/admin-api/') || path === '/' || path.startsWith('/?') || path.startsWith('/assets/'))) {await browser(request,response);return;}
    if(request.headers.origin || request.headers["sec-fetch-site"] === "cross-site") { send(response,failure("FORBIDDEN","当前仅接受本机非浏览器跨站请求")); return; }
    if(method === "GET" && path === ACTUATOR_PROMETHEUS_PATH) { sendPrometheus(response); return; }
    if(desktop && path.startsWith('/api/auth/desktop/')) { await desktop(request,response); return; }
    if(crm && (path.startsWith('/api/crm/') && path !== API_ROUTES.crmAccess || path.startsWith('/api/ai/'))) { await crm(request,response); return; }
    const authorization = request.headers.authorization ?? "";
    const token = /^Bearer ([A-Za-z0-9_-]+)$/.exec(authorization)?.[1] ?? "";
    let result: Result<unknown>;
    if(method === "POST" && path === API_ROUTES.login) {
      const input = await body(request,config.request_body_bytes);
      if(!input.ok) result=input;
      else {
        const email = input.data && typeof input.data==="object" && "email" in input.data && typeof input.data.email==="string" ? input.data.email.trim().toLowerCase() : "invalid";
        result = gate.allow(email,request.socket.remoteAddress ?? "unknown") ? await service.login(input.data) : failure("RATE_LIMITED","登录尝试过多，请稍后重试");
      }
    } else if(method === "GET" && path === API_ROUTES.me) result = await service.me(token);
    else if(method === "GET" && path === API_ROUTES.accountProfile) result = await service.accountProfile(token);
    else if(method === "POST" && path === API_ROUTES.accountProfile) {
      const input=await body(request,config.request_body_bytes);
      result=input.ok?await service.updateAccountProfile(token,input.data):input;
    }
    else if(method === "POST" && path === API_ROUTES.accountGrowth) {
      const input=await body(request,config.request_body_bytes);
      result=input.ok?await service.accountGrowth(token,input.data):input;
    }
    else if(method === "POST" && path === API_ROUTES.accountPassword) {
      const input=await body(request,config.request_body_bytes);
      result=input.ok?await service.changeAccountPassword(token,input.data):input;
    }
    else if(method === "POST" && path === API_ROUTES.logout) result = await service.logout(token);
    else if(method === "POST" && path === API_ROUTES.navigatorPartnerKey) result = await navigatorPartnerKey(service,config,token);
    else if(method === "GET" && path === API_ROUTES.users) result = await service.users(token);
    else if(method === "GET" && path === API_ROUTES.crmAccess) result = await service.crmAccess(token);
    else if(method === "GET" && path === API_ROUTES.navigatorAccess) result = await service.navigatorAccess(token);
    else result = failure("NOT_FOUND","接口不存在");
    send(response,result);
  };
  const server = createServer((request,response) => {
    void dispatch(request,response).catch(() => {
      log.write("ERROR","identity.http","请求处理失败，拒绝响应业务数据");
      send(response,failure("UNAVAILABLE","服务暂不可用"));
    });
  });
  server.requestTimeout = config.request_timeout_seconds*MILLISECONDS_PER_SECOND;
  server.headersTimeout = config.request_timeout_seconds*MILLISECONDS_PER_SECOND;
  server.timeout = config.request_timeout_seconds*MILLISECONDS_PER_SECOND;
  return server;
}
