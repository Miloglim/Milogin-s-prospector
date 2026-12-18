import { useCallback, useEffect, useRef, useState } from "react";
import {
  WEBSITE_BROWSER_CHANNELS,
  WEBSITE_BROWSER_EVENT,
  WEBSITE_MAX_TABS,
  type WebsiteBrowserBounds,
  type WebsiteBrowserChannel,
  type WebsiteBrowserCommand,
  type WebsiteBrowserResult,
  type WebsiteBrowserState,
  type WebsiteTab,
} from "../../../shared/websites";
import type { CapturedContactList } from "../../../shared/website-contact-capture";
import type { WebsiteLoginCredentialStatus } from "../../../shared/website-login-autofill";
import { describeReadContactsFailure } from "../../../shared/website-browser-errors";

const OVERLAY_SELECTOR = [
  ".ant-dropdown",
  ".ant-popover",
  ".ant-modal-root",
  ".ant-drawer",
  ".ob-root",
  '[data-native-view-occlude="true"]',
].join(",");

const HIDDEN_OVERLAY_CLASSES = [
  "ant-dropdown-hidden",
  "ant-popover-hidden",
  "ant-modal-hidden",
  "ant-drawer-hidden",
];

// Mirrors main/events.ts EVENTS.WEBSITE_BROWSER_CONTACTS and the preload whitelist.
const WEBSITE_BROWSER_CONTACTS_EVENT = "websiteBrowser:contacts";

function initialState(siteId: string): WebsiteBrowserState {
  return {
    siteId,
    status: "loading",
    title: "",
    displayUrl: "",
    canGoBack: false,
    canGoForward: false,
    revision: -1,
    tabs: [],
    activeTabId: null,
    maxTabs: WEBSITE_MAX_TABS,
  };
}

function boundsFromRect(rect: DOMRect): WebsiteBrowserBounds {
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
  };
}

function sameBounds(left: WebsiteBrowserBounds | null, right: WebsiteBrowserBounds): boolean {
  return !!left
    && left.x === right.x
    && left.y === right.y
    && left.width === right.width
    && left.height === right.height;
}

function isWebsiteBrowserState(value: unknown): value is WebsiteBrowserState {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<WebsiteBrowserState>;
  return typeof candidate.siteId === "string"
    && (candidate.status === "loading" || candidate.status === "ready" || candidate.status === "failed")
    && typeof candidate.title === "string"
    && typeof candidate.displayUrl === "string"
    && typeof candidate.canGoBack === "boolean"
    && typeof candidate.canGoForward === "boolean"
    && typeof candidate.revision === "number"
    && Number.isFinite(candidate.revision);
}

function isWebsiteTab(value: unknown): value is WebsiteTab {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<WebsiteTab>;
  return typeof candidate.id === "string"
    && typeof candidate.siteId === "string"
    && typeof candidate.url === "string"
    && typeof candidate.title === "string";
}

function normalizeWebsiteBrowserState(value: unknown): WebsiteBrowserState | null {
  if (!isWebsiteBrowserState(value)) return null;
  const candidate = value as WebsiteBrowserState & {
    tabs?: unknown;
    activeTabId?: unknown;
    maxTabs?: unknown;
  };
  const tabs = Array.isArray(candidate.tabs) ? candidate.tabs.filter(isWebsiteTab) : [];
  const activeTabId = typeof candidate.activeTabId === "string" ? candidate.activeTabId : null;
  const maxTabs = typeof candidate.maxTabs === "number"
    && Number.isFinite(candidate.maxTabs)
    && candidate.maxTabs > 0
    ? Math.floor(candidate.maxTabs)
    : WEBSITE_MAX_TABS;
  return { ...value, tabs, activeTabId, maxTabs };
}

function isBrowserResult(value: unknown): value is WebsiteBrowserResult<unknown> {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { ok?: unknown };
  return candidate.ok === true || candidate.ok === false;
}

function isElementVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.hidden) return false;
  if (element.getAttribute("aria-hidden") === "true") return false;
  if (HIDDEN_OVERLAY_CLASSES.some(className => element.classList.contains(className))) return false;
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
}

function overlayPresent(): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)).some(isElementVisible);
}

function unavailableResult<T = unknown>(message: string): WebsiteBrowserResult<T> {
  return { ok: false, error: { code: "NOT_AVAILABLE", message } };
}

function isCapturedContactList(value: unknown): value is CapturedContactList {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<CapturedContactList>;
  return typeof candidate.text === "string"
    && typeof candidate.company === "string"
    && typeof candidate.url === "string"
    && typeof candidate.count === "number"
    && Number.isFinite(candidate.count);
}

function isLoginStatus(value: unknown): value is WebsiteLoginCredentialStatus {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<WebsiteLoginCredentialStatus>;
  return typeof candidate.siteId === "string" && (candidate.saved === true || candidate.saved === false);
}

function isContactCapturePayload(value: unknown): value is { siteId: string; capture: CapturedContactList } {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { siteId?: unknown; capture?: unknown };
  return typeof candidate.siteId === "string" && isCapturedContactList(candidate.capture);
}

export interface WebsiteBrowserContactCapture {
  capture: CapturedContactList;
  captureNonce: number;
}

export interface WebsiteBrowserView {
  hostRef: React.RefObject<HTMLDivElement>;
  state: WebsiteBrowserState;
  occluded: boolean;
  retry: () => void;
  command: (command: WebsiteBrowserCommand) => Promise<WebsiteBrowserResult<unknown>>;
  openExternal: () => Promise<WebsiteBrowserResult<unknown>>;
  readContacts: () => Promise<WebsiteBrowserResult<CapturedContactList>>;
  loginStatus: (siteId: string) => Promise<WebsiteBrowserResult<WebsiteLoginCredentialStatus>>;
  saveLogin: (siteId: string) => Promise<WebsiteBrowserResult<WebsiteLoginCredentialStatus>>;
  clearLogin: (siteId: string) => Promise<WebsiteBrowserResult<WebsiteLoginCredentialStatus>>;
  activateTab: (tabId: string) => Promise<WebsiteBrowserResult<void>>;
  closeTab: (tabId: string) => Promise<WebsiteBrowserResult<void>>;
  contactCapture: WebsiteBrowserContactCapture | null;
}

export function useWebsiteBrowserView(siteId: string | undefined): WebsiteBrowserView {
  const hostRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<WebsiteBrowserState>(() => initialState(siteId ?? ""));
  const [occluded, setOccluded] = useState(false);
  const [contactCapture, setContactCapture] = useState<WebsiteBrowserContactCapture | null>(null);
  const captureNonceRef = useRef(0);
  const readyRef = useRef(false);
  const acceptedRevisionRef = useRef(-1);
  const documentVisibleRef = useRef(true);
  const lastVisibleRef = useRef<boolean | null>(null);
  const lastBoundsRef = useRef<WebsiteBrowserBounds | null>(null);
  const lastActiveTabIdRef = useRef<string | null>(null);
  const hadOpenTabsRef = useRef(false);
  const forceViewSyncRef = useRef<() => void>(() => {});
  const activeSiteId = state.siteId || siteId || "";
  const activeSiteIdRef = useRef(activeSiteId);
  activeSiteIdRef.current = activeSiteId;

  useEffect(() => {
    if (!siteId) return;
    const api = window.api;
    let active = true;
    let boundsFrame: number | undefined;
    let overlayFrame: number | undefined;
    let resizeObserver: ResizeObserver | undefined;

    readyRef.current = false;
    acceptedRevisionRef.current = -1;
    documentVisibleRef.current = document.visibilityState !== "hidden";
    lastVisibleRef.current = null;
    lastBoundsRef.current = null;
    lastActiveTabIdRef.current = null;
    hadOpenTabsRef.current = false;
    forceViewSyncRef.current = () => {};
    setOccluded(false);
    setContactCapture(null);
    setState(initialState(siteId));

    const applyVisible = (visible: boolean) => {
      if (!active) return;
      if (!visible || readyRef.current) {
        if (lastVisibleRef.current === visible) return;
        lastVisibleRef.current = visible;
        void api.invoke(WEBSITE_BROWSER_CHANNELS.setVisible, { visible }).catch(() => {
          /* 可见性同步失败由下一次状态或尺寸变化重试，不打断已加载页面。 */
        });
      }
    };

    const measureBounds = (): WebsiteBrowserBounds => {
      const host = hostRef.current;
      return host ? boundsFromRect(host.getBoundingClientRect()) : { x: 0, y: 0, width: 0, height: 0 };
    };

    const sendBounds = () => {
      if (!active) return;
      const bounds = measureBounds();
      if (sameBounds(lastBoundsRef.current, bounds)) return;
      lastBoundsRef.current = bounds;
      void api.invoke(WEBSITE_BROWSER_CHANNELS.setBounds, bounds).catch(() => {
        /* 边界重发是幂等补偿，主视图关闭或重建后由下一轮观察继续。 */
      });
    };

    const scheduleBounds = () => {
      if (!active || boundsFrame !== undefined) return;
      boundsFrame = window.requestAnimationFrame(() => {
        boundsFrame = undefined;
        sendBounds();
      });
    };

    const syncOcclusion = () => {
      if (!active) return;
      const nextOccluded = overlayPresent();
      setOccluded(nextOccluded);
      applyVisible(!nextOccluded && documentVisibleRef.current);
    };

    const scheduleOcclusion = () => {
      if (!active || overlayFrame !== undefined) return;
      overlayFrame = window.requestAnimationFrame(() => {
        overlayFrame = undefined;
        syncOcclusion();
      });
    };

    forceViewSyncRef.current = () => {
      lastVisibleRef.current = null;
      lastBoundsRef.current = null;
      syncOcclusion();
      scheduleBounds();
    };

    const acceptState = (next: WebsiteBrowserState): boolean => {
      if (!active || next.revision <= acceptedRevisionRef.current) return false;
      acceptedRevisionRef.current = next.revision;
      if (next.status === "ready") readyRef.current = true;
      else if (next.status === "failed") readyRef.current = false;
      setState(previous => next.revision > previous.revision ? next : previous);
      if (next.status === "ready") scheduleBounds();
      syncOcclusion();
      return true;
    };

    const offState = api.on(WEBSITE_BROWSER_EVENT, (payload: unknown) => {
      const next = normalizeWebsiteBrowserState(payload);
      if (next) acceptState(next);
    });

    let offContacts = () => {};
    try {
      offContacts = api.on(WEBSITE_BROWSER_CONTACTS_EVENT, (payload: unknown) => {
        if (!isContactCapturePayload(payload) || payload.siteId !== activeSiteIdRef.current) return;
        captureNonceRef.current += 1;
        setContactCapture({ capture: payload.capture, captureNonce: captureNonceRef.current });
      });
    } catch {
      // Mixed-version startup may not whitelist the new push channel until main finishes deploying.
      console.debug("[website-browser] contact event subscription unavailable");
    }

    const initialBounds = measureBounds();
    lastBoundsRef.current = initialBounds;
    void api.invoke(WEBSITE_BROWSER_CHANNELS.open, { siteId, bounds: initialBounds })
      .then((result: unknown) => {
        if (!active) return;
        if (!isBrowserResult(result)) {
          readyRef.current = false;
          setState(previous => ({ ...previous, status: "failed", message: "浏览器没有返回状态" }));
          applyVisible(false);
          return;
        }
        if (!result.ok) {
          readyRef.current = false;
          setState(previous => ({ ...previous, status: "failed", message: result.error.message }));
          applyVisible(false);
          return;
        }
        const normalized = normalizeWebsiteBrowserState(result.data);
        if (!normalized) {
          readyRef.current = false;
          setState(previous => ({ ...previous, status: "failed", message: "浏览器状态格式无效" }));
          applyVisible(false);
          return;
        }
        acceptState(normalized);
      })
      .catch(() => {
        if (!active) return;
        readyRef.current = false;
        setState(previous => ({ ...previous, status: "failed", message: "浏览器连接失败" }));
        applyVisible(false);
      });

    if (typeof ResizeObserver !== "undefined" && hostRef.current) {
      resizeObserver = new ResizeObserver(scheduleBounds);
      resizeObserver.observe(hostRef.current);
    }

    const overlayObserver = new MutationObserver(scheduleOcclusion);
    overlayObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "aria-hidden", "data-native-view-occlude"],
    });

    const onVisibilityChange = () => {
      documentVisibleRef.current = document.visibilityState !== "hidden";
      if (documentVisibleRef.current) scheduleBounds();
      syncOcclusion();
    };

    window.addEventListener("resize", scheduleBounds);
    document.addEventListener("visibilitychange", onVisibilityChange);
    scheduleOcclusion();

    return () => {
      active = false;
      forceViewSyncRef.current = () => {};
      void api.invoke(WEBSITE_BROWSER_CHANNELS.close).catch(() => {
        /* 卸载时关闭是兜底；主进程若已销毁视图，重复关闭无需打扰用户。 */
      });
      offState();
      offContacts();
      resizeObserver?.disconnect();
      overlayObserver.disconnect();
      window.removeEventListener("resize", scheduleBounds);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (boundsFrame !== undefined) window.cancelAnimationFrame(boundsFrame);
      if (overlayFrame !== undefined) window.cancelAnimationFrame(overlayFrame);
    };
  }, [attempt, siteId]);

  useEffect(() => {
    const previousActiveTabId = lastActiveTabIdRef.current;
    const hadOpenTabs = hadOpenTabsRef.current;
    const hasOpenTabs = state.tabs.length > 0;
    lastActiveTabIdRef.current = state.activeTabId;
    hadOpenTabsRef.current = hasOpenTabs;

    const activeTabChanged = previousActiveTabId !== state.activeTabId;
    const restoredOpenTabs = !hadOpenTabs && hasOpenTabs;
    if (!hasOpenTabs || (!activeTabChanged && !restoredOpenTabs)) return;
    forceViewSyncRef.current();
  }, [state.activeTabId, state.tabs.length]);

  useEffect(() => {
    if (!activeSiteId || state.status !== "ready") return;
    const api = window.api;
    void api.invoke(WEBSITE_BROWSER_CHANNELS.startContactWatch, { siteId: activeSiteId }).catch(() => {
      /* Older main builds may lack the watch channel; the one-shot URL probe still works. */
    });
    return () => {
      void api.invoke(WEBSITE_BROWSER_CHANNELS.stopContactWatch, { siteId: activeSiteId }).catch(() => {
        /* Closing or switching the view also stops the watch; this is best-effort cleanup. */
      });
    };
  }, [activeSiteId, state.status]);

  const retry = useCallback(() => {
    if (!siteId) return;
    setState(initialState(siteId));
    setAttempt(value => value + 1);
  }, [siteId]);

  const command = useCallback(async (nextCommand: WebsiteBrowserCommand): Promise<WebsiteBrowserResult<unknown>> => {
    if (!activeSiteId) return unavailableResult("网站地址无效");
    try {
      const result: unknown = await window.api.invoke(WEBSITE_BROWSER_CHANNELS.command, { command: nextCommand });
      return isBrowserResult(result) ? result : unavailableResult("浏览器没有响应");
    } catch {
      // IPC rejection is surfaced to the toolbar without collapsing the loaded view.
      return unavailableResult("浏览器命令失败");
    }
  }, [activeSiteId]);

  const openExternal = useCallback(async (): Promise<WebsiteBrowserResult<unknown>> => {
    if (!activeSiteId) return unavailableResult("网站地址无效");
    try {
      const result: unknown = await window.api.invoke(WEBSITE_BROWSER_CHANNELS.openExternal, { siteId: activeSiteId });
      return isBrowserResult(result) ? result : unavailableResult("系统浏览器没有响应");
    } catch {
      // The browser view remains usable when system-browser handoff is unavailable.
      return unavailableResult("无法打开系统浏览器");
    }
  }, [activeSiteId]);

  const readContacts = useCallback(async (): Promise<WebsiteBrowserResult<CapturedContactList>> => {
    if (!activeSiteId) return unavailableResult("网站地址无效");
    try {
      const result: unknown = await window.api.invoke(WEBSITE_BROWSER_CHANNELS.readContacts, { siteId: activeSiteId });
      if (!isBrowserResult(result)) return unavailableResult("浏览器没有响应");
      if (!result.ok) return result;
      if (!isCapturedContactList(result.data)) return unavailableResult("浏览器没有返回联系人");
      return { ok: true, data: result.data };
    } catch (error) {
      // IPC rejection is surfaced in the parser panel and leaves existing rows untouched.
      const failure = describeReadContactsFailure(error);
      console.debug(`[website-browser] readContacts failed code=${failure.code}`);
      return { ok: false, error: failure };
    }
  }, [activeSiteId]);

  const loginStatus = useCallback(async (siteId: string): Promise<WebsiteBrowserResult<WebsiteLoginCredentialStatus>> => {
    if (!siteId) return unavailableResult("网站地址无效");
    try {
      const result: unknown = await window.api.invoke(WEBSITE_BROWSER_CHANNELS.loginStatus, { siteId });
      if (!isBrowserResult(result)) return unavailableResult("浏览器没有响应");
      if (!result.ok) return result;
      if (!isLoginStatus(result.data)) return unavailableResult("登录信息状态无效");
      return { ok: true, data: result.data };
    } catch {
      // Older main builds may not have the login channels; the toolbar hides the entry then.
      return unavailableResult("无法读取登录信息");
    }
  }, []);

  const saveLogin = useCallback(async (siteId: string): Promise<WebsiteBrowserResult<WebsiteLoginCredentialStatus>> => {
    if (!siteId) return unavailableResult("网站地址无效");
    try {
      const result: unknown = await window.api.invoke(WEBSITE_BROWSER_CHANNELS.saveLogin, { siteId });
      if (!isBrowserResult(result)) return unavailableResult("浏览器没有响应");
      if (!result.ok) return result;
      if (!isLoginStatus(result.data)) return unavailableResult("登录信息状态无效");
      return { ok: true, data: result.data };
    } catch {
      return unavailableResult("保存登录信息失败");
    }
  }, []);

  const clearLogin = useCallback(async (siteId: string): Promise<WebsiteBrowserResult<WebsiteLoginCredentialStatus>> => {
    if (!siteId) return unavailableResult("网站地址无效");
    try {
      const result: unknown = await window.api.invoke(WEBSITE_BROWSER_CHANNELS.clearLogin, { siteId });
      if (!isBrowserResult(result)) return unavailableResult("浏览器没有响应");
      if (!result.ok) return result;
      if (!isLoginStatus(result.data)) return unavailableResult("登录信息状态无效");
      return { ok: true, data: result.data };
    } catch {
      return unavailableResult("清除登录信息失败");
    }
  }, []);

  const runTabAction = useCallback(async (
    channel: WebsiteBrowserChannel,
    tabId: string,
  ): Promise<WebsiteBrowserResult<void>> => {
    if (!tabId) return unavailableResult("标签页无效");
    try {
      const result: unknown = await window.api.invoke(channel, { tabId });
      if (!isBrowserResult(result)) return unavailableResult("浏览器没有响应");
      if (!result.ok) return result;
      return { ok: true, data: undefined };
    } catch {
      // A main process still being replaced may not have the tab channels yet.
      return unavailableResult("标签页操作失败");
    }
  }, []);

  const activateTab = useCallback(async (tabId: string): Promise<WebsiteBrowserResult<void>> => {
    const result = await runTabAction(WEBSITE_BROWSER_CHANNELS.activateTab, tabId);
    if (result.ok) setState(previous => ({ ...previous, activeTabId: tabId }));
    return result;
  }, [runTabAction]);

  const closeTab = useCallback(async (tabId: string): Promise<WebsiteBrowserResult<void>> => {
    const result = await runTabAction(WEBSITE_BROWSER_CHANNELS.closeTab, tabId);
    if (result.ok) {
      setState(previous => {
        const index = previous.tabs.findIndex(tab => tab.id === tabId);
        const tabs = previous.tabs.filter(tab => tab.id !== tabId);
        if (previous.activeTabId !== tabId) return { ...previous, tabs };
        const replacement = tabs[Math.min(Math.max(index, 0), tabs.length - 1)] ?? null;
        return { ...previous, tabs, activeTabId: replacement?.id ?? null };
      });
    }
    return result;
  }, [runTabAction]);

  return {
    hostRef,
    state,
    occluded,
    retry,
    command,
    openExternal,
    readContacts,
    loginStatus,
    saveLogin,
    clearLogin,
    activateTab,
    closeTab,
    contactCapture,
  };
}
