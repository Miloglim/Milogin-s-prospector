import { useEffect, useState } from "react";
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  ExportOutlined,
  HomeOutlined,
  ReloadOutlined,
  StopOutlined,
} from "@ant-design/icons";
import {
  displayWebsiteUrl,
  isSafeExternalUrl,
  websiteById,
  type WebsiteBrowserCommand,
} from "../../../shared/websites";
import { useWebsiteBrowserView } from "./useWebsiteBrowserView";
import "./leads.css";

function safeOrigin(displayUrl: string, fallbackUrl: string): string {
  const candidate = displayWebsiteUrl(displayUrl || fallbackUrl);
  if (!isSafeExternalUrl(candidate)) return "";
  return new URL(candidate).origin;
}

export function WebsiteBrowserPage({ siteId }: { siteId: string }) {
  const entry = websiteById(siteId);
  const view = useWebsiteBrowserView(siteId);
  const [notice, setNotice] = useState("");
  const [hasLoaded, setHasLoaded] = useState(false);
  const { state } = view;
  const siteName = entry?.name || state.title || siteId || "网站";
  const origin = safeOrigin(state.displayUrl, entry?.url ?? "");
  const showSkeleton = state.status === "loading" && !hasLoaded;

  useEffect(() => {
    setHasLoaded(false);
    setNotice("");
  }, [siteId]);

  useEffect(() => {
    if (state.status === "ready") setHasLoaded(true);
  }, [state.status]);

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

  const retry = () => {
    setNotice("");
    setHasLoaded(false);
    view.retry();
  };

  return (
    <div className="website-browser-page">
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
            title="主页"
            aria-label="主页"
            disabled={state.status === "failed"}
            onClick={() => void runCommand("home")}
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
    </div>
  );
}
