import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CloseOutlined,
  ExportOutlined,
  HomeOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  StopOutlined,
  TableOutlined,
} from "@ant-design/icons";
import { message } from "antd";
import {
  displayWebsiteUrl,
  isSafeExternalUrl,
  websiteById,
  type WebsiteBrowserCommand,
  type WebsiteTab,
} from "../../../shared/websites";
import type { CapturedContactList } from "../../../shared/website-contact-capture";
import { isLoginAutofillSite } from "../../../shared/website-login-autofill";
import { siteToolFor } from "../../../shared/site-tools";
import { useWebsiteBrowserView } from "./useWebsiteBrowserView";
import { ContactParserPanel } from "./ContactParserPanel";
import { websiteIconUrl } from "./website-icons";
import "./leads.css";
import "../../components/FluentPage.css";

const LOAD_TOKEN_MIN_INTERVAL_MS = 800;

function companyKey(capture: CapturedContactList): string {
  return `${capture.url}\n${capture.company.trim()}`;
}

function safeOrigin(displayUrl: string, fallbackUrl: string): string {
  const candidate = displayWebsiteUrl(displayUrl || fallbackUrl);
  if (!isSafeExternalUrl(candidate)) return "";
  return new URL(candidate).origin;
}

function tabLabel(tab: WebsiteTab): string {
  return tab.title.trim() || websiteById(tab.siteId)?.name || tab.siteId;
}

function WebsiteTabIcon({ tab }: { tab: WebsiteTab }) {
  const iconUrl = websiteIconUrl(tab.siteId);
  const [failed, setFailed] = useState(false);
  if (iconUrl && !failed) {
    return (
      <img
        className="website-browser-tab-icon"
        src={iconUrl}
        alt=""
        draggable={false}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span className="website-browser-tab-glyph" aria-hidden="true">
      {Array.from(tabLabel(tab))[0] ?? "网"}
    </span>
  );
}

export function WebsiteBrowserPage({ siteId }: { siteId: string }) {
  const navigate = useNavigate();
  const view = useWebsiteBrowserView(siteId);
  const [notice, setNotice] = useState("");
  const [hasLoaded, setHasLoaded] = useState(false);
  const [parserOpen, setParserOpen] = useState(false);
  const [parserMounted, setParserMounted] = useState(false);
  const [initialCapture, setInitialCapture] = useState<CapturedContactList | undefined>();
  const [captureNonce, setCaptureNonce] = useState(0);
  const [loginSaved, setLoginSaved] = useState(false);
  const [loadToken, setLoadToken] = useState(0);
  const loadedUrlRef = useRef("");
  const lastTokenBumpRef = useRef(0);
  const tokenTimerRef = useRef<number | null>(null);
  const probedUrlsRef = useRef<Set<string>>(new Set());
  const dismissedCompanyRef = useRef("");
  const probeSeqRef = useRef(0);
  const siteIdRef = useRef(siteId);
  const panelCaptureNonceRef = useRef(0);
  const handledCaptureNonceRef = useRef(0);
  const latestCompanyKeyRef = useRef("");
  const { state } = view;
  const activeTab = state.tabs.find(tab => tab.id === state.activeTabId) ?? null;
  const activeSiteId = activeTab?.siteId || state.siteId || siteId;
  const entry = websiteById(activeSiteId);
  const siteName = activeTab ? tabLabel(activeTab) : entry?.name || state.title || activeSiteId || "网站";
  const origin = safeOrigin(state.displayUrl, entry?.url ?? "");
  const showSkeleton = state.status === "loading" && !hasLoaded;
  const supportsContactParser = siteToolFor(activeSiteId)?.id === "contact-parser";
  const supportsLoginReminder = isLoginAutofillSite(activeSiteId);
  siteIdRef.current = activeSiteId;

  useEffect(() => {
    if (!supportsLoginReminder || state.status !== "ready") return;
    let cancelled = false;
    void view.loginStatus(activeSiteId).then(result => {
      if (cancelled) return;
      setLoginSaved(result.ok && result.data.saved);
    });
    return () => { cancelled = true; };
  }, [activeSiteId, state.status, supportsLoginReminder, view.loginStatus]);

  useEffect(() => {
    if (state.revision < 0) return;
    if (state.activeTabId === null) {
      navigate({ to: "/leads/navigation", replace: true });
      return;
    }
    if (!activeTab || activeTab.siteId === siteId) return;
    navigate({
      to: "/leads/browser/$siteId",
      params: { siteId: activeTab.siteId },
      replace: true,
    });
  }, [activeTab, navigate, siteId, state.activeTabId, state.revision]);

  useEffect(() => {
    setHasLoaded(false);
    setNotice("");
    setParserOpen(false);
    setParserMounted(false);
    setInitialCapture(undefined);
    setCaptureNonce(0);
    loadedUrlRef.current = "";
    lastTokenBumpRef.current = 0;
    probedUrlsRef.current = new Set();
    dismissedCompanyRef.current = "";
    probeSeqRef.current += 1;
    panelCaptureNonceRef.current = 0;
    handledCaptureNonceRef.current = 0;
    latestCompanyKeyRef.current = "";
    if (tokenTimerRef.current !== null) {
      window.clearTimeout(tokenTimerRef.current);
      tokenTimerRef.current = null;
    }
  }, [activeSiteId]);

  useEffect(() => {
    if (state.status === "ready") setHasLoaded(true);
  }, [state.status]);

  useEffect(() => {
    if (tokenTimerRef.current !== null) {
      window.clearTimeout(tokenTimerRef.current);
      tokenTimerRef.current = null;
    }
    if (state.status !== "ready" || !state.displayUrl) return;
    if (state.displayUrl === loadedUrlRef.current) return;
    loadedUrlRef.current = state.displayUrl;
    const wait = LOAD_TOKEN_MIN_INTERVAL_MS - (Date.now() - lastTokenBumpRef.current);
    if (wait <= 0) {
      lastTokenBumpRef.current = Date.now();
      setLoadToken(token => token + 1);
      return;
    }
    tokenTimerRef.current = window.setTimeout(() => {
      tokenTimerRef.current = null;
      lastTokenBumpRef.current = Date.now();
      setLoadToken(token => token + 1);
    }, wait);
  }, [state.status, state.displayUrl]);

  useEffect(() => () => {
    if (tokenTimerRef.current !== null) window.clearTimeout(tokenTimerRef.current);
  }, []);

  const presentCapture = useCallback((capture: CapturedContactList) => {
    panelCaptureNonceRef.current += 1;
    latestCompanyKeyRef.current = companyKey(capture);
    setCaptureNonce(panelCaptureNonceRef.current);
    setInitialCapture(capture);
    setParserMounted(true);
    setParserOpen(true);
  }, []);

  useEffect(() => {
    if (!supportsContactParser || loadToken === 0) return;
    const url = loadedUrlRef.current;
    if (!url || probedUrlsRef.current.has(url)) return;
    probedUrlsRef.current.add(url);
    const requestedSite = activeSiteId;
    const probe = ++probeSeqRef.current;
    void view.readContacts().then(result => {
      if (probe !== probeSeqRef.current || requestedSite !== siteIdRef.current || loadedUrlRef.current !== url) return;
      if (!result.ok) {
        console.debug(`[website-browser] contact probe failed ${result.error.code}: ${result.error.message}`);
        return;
      }
      if (result.data.count <= 0 || companyKey(result.data) === dismissedCompanyRef.current) return;
      presentCapture(result.data);
    }).catch(error => {
      // readContacts already converts IPC failures to results; this is a last-resort trace only.
      if (probe === probeSeqRef.current) {
        console.debug(`[website-browser] contact probe failed UNKNOWN: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }, [activeSiteId, loadToken, supportsContactParser, view.readContacts, presentCapture]);

  useEffect(() => {
    const latest = view.contactCapture;
    if (!latest) return;
    if (latest.captureNonce <= handledCaptureNonceRef.current) return;
    handledCaptureNonceRef.current = latest.captureNonce;
    if (parserOpen) {
      presentCapture(latest.capture);
      return;
    }
    if (latest.capture.count <= 0 || companyKey(latest.capture) === dismissedCompanyRef.current) return;
    presentCapture(latest.capture);
  }, [view.contactCapture, parserOpen, presentCapture]);

  const runCommand = async (command: WebsiteBrowserCommand) => {
    setNotice("");
    const result = await view.command(command);
    if (!result.ok) setNotice(result.error.message);
  };

  const openExternal = async () => {
    setNotice("");
    const result = await view.openExternal();
    if (!result.ok) setNotice(result.error.message);
  };

  const saveLogin = async () => {
    setNotice("");
    const result = await view.saveLogin(activeSiteId);
    if (!result.ok) {
      message.error(result.error.message);
      return;
    }
    setLoginSaved(true);
    message.success("已保存，下次登录页会自动填充");
  };

  const clearLogin = async () => {
    setNotice("");
    const result = await view.clearLogin(activeSiteId);
    if (!result.ok) {
      message.error(result.error.message);
      return;
    }
    setLoginSaved(false);
    message.success("已清除登录信息");
  };

  const retry = () => {
    setNotice("");
    setHasLoaded(false);
    view.retry();
  };

  const toggleParser = () => {
    setParserMounted(true);
    if (parserOpen) {
      dismissedCompanyRef.current = latestCompanyKeyRef.current || `${state.displayUrl}\n`;
      setParserOpen(false);
      return;
    }
    setParserOpen(true);
  };

  const closeParser = () => {
    dismissedCompanyRef.current = latestCompanyKeyRef.current || `${state.displayUrl}\n`;
    setParserOpen(false);
  };

  return (
    <div className="website-browser-page fluent-page">
      <div className="website-browser-tabbar">
        {state.activeTabId !== null && state.tabs.length > 0 ? (
          <div className="website-browser-tablist" role="tablist" aria-label="网站标签页">
            {state.tabs.map(tab => {
              const active = tab.id === state.activeTabId;
              const label = tabLabel(tab);
              return (
                <div
                  key={tab.id}
                  className={`website-browser-tab${active ? " is-active" : ""}`}
                  data-tab-id={tab.id}
                  onAuxClick={event => {
                    if (event.button !== 1) return;
                    event.preventDefault();
                    void view.closeTab(tab.id);
                  }}
                >
                  <button
                    type="button"
                    className="website-browser-tab-main"
                    role="tab"
                    aria-selected={active}
                    title={label}
                    onClick={() => void view.activateTab(tab.id)}
                  >
                    <WebsiteTabIcon tab={tab} />
                    <span className="website-browser-tab-title">{label}</span>
                  </button>
                  <button
                    type="button"
                    className="website-browser-tab-close"
                    title="关闭标签"
                    aria-label={`关闭 ${label}`}
                    onClick={event => {
                      event.stopPropagation();
                      void view.closeTab(tab.id);
                    }}
                  >
                    <CloseOutlined aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="website-browser-tablist is-empty" role="tablist" aria-label="网站标签页">
            <span className="website-browser-tab-empty" role="status">暂无打开的标签</span>
          </div>
        )}
        {state.tabs.length < state.maxTabs && (
          <a
            className="website-browser-tab-add"
            href="#/leads/navigation"
            title="打开新标签"
            aria-label="打开新标签"
          >
            <PlusOutlined aria-hidden="true" />
          </a>
        )}
      </div>

      <div className="website-browser-toolbar" role="toolbar" aria-label="网站浏览工具栏">
        <div className="website-browser-actions">
          <button
            type="button"
            title="后退"
            aria-label="后退"
            disabled={!state.canGoBack || state.status === "failed"}
            onClick={() => void runCommand("back")}
          >
            <ArrowLeftOutlined aria-hidden="true" />
          </button>
          <button
            type="button"
            title="前进"
            aria-label="前进"
            disabled={!state.canGoForward || state.status === "failed"}
            onClick={() => void runCommand("forward")}
          >
            <ArrowRightOutlined aria-hidden="true" />
          </button>
          <button
            type="button"
            title={state.status === "loading" ? "停止加载" : "刷新"}
            aria-label={state.status === "loading" ? "停止加载" : "刷新"}
            disabled={state.status === "failed"}
            onClick={() => void runCommand(state.status === "loading" ? "stop" : "reload")}
          >
            {state.status === "loading" ? <StopOutlined aria-hidden="true" /> : <ReloadOutlined aria-hidden="true" />}
          </button>
          <button
            type="button"
            title="返回导航"
            aria-label="返回导航"
            onClick={() => { window.location.hash = "#/leads/navigation"; }}
          >
            <HomeOutlined aria-hidden="true" />
          </button>
        </div>

        <div className="website-browser-identity">
          <span className="website-browser-title">{siteName}</span>
          <span className={`website-browser-origin${notice ? " is-error" : ""}`}>
            {notice || origin || "正在确认安全域名"}
          </span>
        </div>

        <div className="website-browser-tools">
          {supportsLoginReminder && (
            <>
              <button
                type="button"
                className={`website-browser-login${loginSaved ? " is-active" : ""}`}
                title={loginSaved ? "更新登录信息" : "保存登录信息"}
                aria-label={loginSaved ? "更新登录信息" : "保存登录信息"}
                aria-pressed={loginSaved}
                onClick={() => void saveLogin()}
              >
                <KeyOutlined aria-hidden="true" />
              </button>
              {loginSaved && (
                <button
                  type="button"
                  className="website-browser-login-clear"
                  title="清除登录信息"
                  aria-label="清除登录信息"
                  onClick={() => void clearLogin()}
                >
                  <CloseOutlined aria-hidden="true" />
                </button>
              )}
            </>
          )}
          {supportsContactParser && (
            <button
              type="button"
              className={`website-browser-contact-parser${parserOpen ? " is-active" : ""}`}
              title="客户线索整理"
              aria-label="客户线索整理"
              aria-pressed={parserOpen}
              onClick={toggleParser}
            >
              <TableOutlined aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="website-browser-external"
            title="用系统浏览器打开"
            aria-label="用系统浏览器打开"
            onClick={() => void openExternal()}
          >
            <ExportOutlined aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="website-browser-body">
        <div ref={view.hostRef} className="website-browser-host" data-testid="website-browser-host">
          {showSkeleton && (
            <div className="website-browser-skeleton" role="status" aria-label="正在加载网页">
              <span />
              <span />
              <span />
            </div>
          )}
          {state.status === "failed" && (
            <div className="website-browser-failure" role="alert">
              <strong>网页没有打开</strong>
              <span>{state.message || `无法加载 ${siteName}`}</span>
              <button type="button" onClick={retry}>重试</button>
            </div>
          )}
        </div>
        {supportsContactParser && parserMounted && (
          <ContactParserPanel
            open={parserOpen}
            onClose={closeParser}
            readPage={view.readContacts}
            initialCapture={initialCapture}
            captureNonce={captureNonce}
            onCaptureApplied={capture => { latestCompanyKeyRef.current = companyKey(capture); }}
          />
        )}
      </div>
    </div>
  );
}
