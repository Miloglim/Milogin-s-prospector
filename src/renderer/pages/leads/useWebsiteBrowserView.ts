import { useCallback, useEffect, useRef, useState } from "react";
import {
  WEBSITE_BROWSER_CHANNELS,
  WEBSITE_BROWSER_EVENT,
  type WebsiteBrowserBounds,
  type WebsiteBrowserCommand,
  type WebsiteBrowserResult,
  type WebsiteBrowserState,
} from "../../../shared/websites";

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

function initialState(siteId: string): WebsiteBrowserState {
  return {
    siteId,
    status: "loading",
    title: "",
    displayUrl: "",
    canGoBack: false,
    canGoForward: false,
    revision: -1,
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

function unavailableResult(message: string): WebsiteBrowserResult<unknown> {
  return { ok: false, error: { code: "NOT_AVAILABLE", message } };
}

export interface WebsiteBrowserView {
  hostRef: React.RefObject<HTMLDivElement>;
  state: WebsiteBrowserState;
  occluded: boolean;
  retry: () => void;
  command: (command: WebsiteBrowserCommand) => Promise<WebsiteBrowserResult<unknown>>;
  openExternal: () => Promise<WebsiteBrowserResult<unknown>>;
}

export function useWebsiteBrowserView(siteId: string | undefined): WebsiteBrowserView {
  const hostRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<WebsiteBrowserState>(() => initialState(siteId ?? ""));
  const [occluded, setOccluded] = useState(false);
  const readyRef = useRef(false);
  const acceptedRevisionRef = useRef(-1);
  const documentVisibleRef = useRef(true);
  const lastVisibleRef = useRef<boolean | null>(null);
  const lastBoundsRef = useRef<WebsiteBrowserBounds | null>(null);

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
    setOccluded(false);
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

    const acceptState = (next: WebsiteBrowserState): boolean => {
      if (!active || next.siteId !== siteId || next.revision <= acceptedRevisionRef.current) return false;
      acceptedRevisionRef.current = next.revision;
      if (next.status === "ready") readyRef.current = true;
      else if (next.status === "failed") readyRef.current = false;
      setState(previous => next.revision > previous.revision ? { ...next, siteId } : previous);
      if (next.status === "ready") scheduleBounds();
      syncOcclusion();
      return true;
    };

    const offState = api.on(WEBSITE_BROWSER_EVENT, (payload: unknown) => {
      if (!isWebsiteBrowserState(payload) || payload.siteId !== siteId) return;
      acceptState(payload);
    });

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
        if (!isWebsiteBrowserState(result.data)) {
          readyRef.current = false;
          setState(previous => ({ ...previous, status: "failed", message: "浏览器状态格式无效" }));
          applyVisible(false);
          return;
        }
        acceptState(result.data);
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
      void api.invoke(WEBSITE_BROWSER_CHANNELS.close).catch(() => {
        /* 卸载时关闭是兜底；主进程若已销毁视图，重复关闭无需打扰用户。 */
      });
      offState();
      resizeObserver?.disconnect();
      overlayObserver.disconnect();
      window.removeEventListener("resize", scheduleBounds);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (boundsFrame !== undefined) window.cancelAnimationFrame(boundsFrame);
      if (overlayFrame !== undefined) window.cancelAnimationFrame(overlayFrame);
    };
  }, [attempt, siteId]);

  const retry = useCallback(() => {
    if (!siteId) return;
    setState(initialState(siteId));
    setAttempt(value => value + 1);
  }, [siteId]);

  const command = useCallback(async (nextCommand: WebsiteBrowserCommand): Promise<WebsiteBrowserResult<unknown>> => {
    if (!siteId) return unavailableResult("网站地址无效");
    try {
      const result: unknown = await window.api.invoke(WEBSITE_BROWSER_CHANNELS.command, { command: nextCommand });
      return isBrowserResult(result) ? result : unavailableResult("浏览器没有响应");
    } catch {
      // IPC rejection is surfaced to the toolbar without collapsing the loaded view.
      return unavailableResult("浏览器命令失败");
    }
  }, [siteId]);

  const openExternal = useCallback(async (): Promise<WebsiteBrowserResult<unknown>> => {
    if (!siteId) return unavailableResult("网站地址无效");
    try {
      const result: unknown = await window.api.invoke(WEBSITE_BROWSER_CHANNELS.openExternal, { siteId });
      return isBrowserResult(result) ? result : unavailableResult("系统浏览器没有响应");
    } catch {
      // The browser view remains usable when system-browser handoff is unavailable.
      return unavailableResult("无法打开系统浏览器");
    }
  }, [siteId]);

  return { hostRef, state, occluded, retry, command, openExternal };
}
