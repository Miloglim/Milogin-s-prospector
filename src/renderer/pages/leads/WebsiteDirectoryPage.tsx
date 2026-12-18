import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowRightOutlined,
  ClockCircleOutlined,
  ExportOutlined,
  SearchOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import {
  WEBSITE_BROWSER_CHANNELS,
  WEBSITE_CATALOG,
  WEBSITE_CATEGORIES,
  WEBSITE_CATEGORY_LABELS,
  WEBSITE_MAX_TABS,
  searchWebsites,
  type WebsiteCategory,
  type WebsiteEntry,
} from "../../../shared/websites";
import { siteToolFor } from "../../../shared/site-tools";
import { useOptionalIdentity } from "../../IdentityContext";
import "./leads.css";
import "./LeadsFluent.css";
import { websiteIconUrl } from "./website-icons";

type CategoryFilter = WebsiteCategory | "all";

interface RecentWebsite {
  id: string;
  openedAt: number;
}

const TAB_LIMIT_MESSAGE = `最多同时打开 ${WEBSITE_MAX_TABS} 个标签页`;
const NOTICE_DURATION_MS = 4000;
const RECENT_LIMIT = 4;
const RECENT_STORAGE_PREFIX = "prospector.website-directory.recent.v1";
const QUICK_WEBSITE_IDS = ["waimao", "linkedin", "tianyancha", "maersk", "qcc"] as const;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const CATEGORY_FILTERS: ReadonlyArray<{ key: CategoryFilter; label: string }> = [
  { key: "all", label: "全部" },
  ...WEBSITE_CATEGORIES.map(category => ({ key: category, label: WEBSITE_CATEGORY_LABELS[category] })),
];

const QUICK_WEBSITES = QUICK_WEBSITE_IDS
  .map(id => WEBSITE_CATALOG.find(entry => entry.id === id))
  .filter((entry): entry is WebsiteEntry => !!entry);

const CATEGORY_GROUPS = WEBSITE_CATEGORIES.map(category => ({
  category,
  label: WEBSITE_CATEGORY_LABELS[category],
  entries: WEBSITE_CATALOG.filter(entry => entry.category === category),
}));

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    // Static catalog URLs are validated by shared tests; keep malformed rows harmless.
    return "";
  }
}

function firstGlyph(entry: WebsiteEntry): string {
  return Array.from(entry.name.trim())[0] ?? "网";
}

function recentStorageKey(userId: string): string {
  return `${RECENT_STORAGE_PREFIX}:${encodeURIComponent(userId)}`;
}

function readRecentWebsites(userId: string): RecentWebsite[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(recentStorageKey(userId)) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is RecentWebsite => !!value
        && typeof value === "object"
        && typeof (value as RecentWebsite).id === "string"
        && Number.isFinite((value as RecentWebsite).openedAt)
        && WEBSITE_CATALOG.some(entry => entry.id === (value as RecentWebsite).id))
      .slice(0, RECENT_LIMIT);
  } catch {
    // Corrupt local preferences should not stop the directory from opening.
    return [];
  }
}

function recentTimeLabel(openedAt: number): string {
  const elapsed = Math.max(0, Date.now() - openedAt);
  if (elapsed < MINUTE_MS) return "刚刚";
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)} 分钟前`;
  if (elapsed < DAY_MS) return `${Math.floor(elapsed / HOUR_MS)} 小时前`;
  return `${Math.floor(elapsed / DAY_MS)} 天前`;
}

function WebsiteMark({ entry, className = "" }: { entry: WebsiteEntry; className?: string }) {
  const iconUrl = websiteIconUrl(entry.id);
  // A broken bundled icon falls back to the glyph instead of an empty tile.
  const [iconFailed, setIconFailed] = useState(false);
  const showIcon = Boolean(iconUrl) && !iconFailed;
  return (
    <span className={`website-directory-mark${showIcon ? " is-icon" : ""}${className ? ` ${className}` : ""}`} aria-hidden="true">
      {iconUrl && !iconFailed ? (
        <img
          className="website-directory-icon"
          src={iconUrl}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setIconFailed(true)}
        />
      ) : (
        firstGlyph(entry)
      )}
    </span>
  );
}

function WebsiteCard({ entry, onOpen }: { entry: WebsiteEntry; onOpen: () => void }) {
  const tool = siteToolFor(entry.id);
  return (
    <button
      type="button"
      className={`website-directory-card${tool ? " has-tool" : ""}`}
      data-category={entry.category}
      data-site-id={entry.id}
      onClick={onOpen}
    >
      {tool && (
        <span className="website-directory-tool" title={tool.label} aria-hidden="true">
          <ToolOutlined />
        </span>
      )}
      <WebsiteMark entry={entry} />
      <span className="website-directory-copy">
        <span className="website-directory-name">{entry.name}</span>
        <span className="website-directory-host">{hostnameOf(entry.url)}</span>
      </span>
    </button>
  );
}

function QuickWebsite({ entry, primary, onOpen }: { entry: WebsiteEntry; primary: boolean; onOpen: () => void }) {
  const tool = siteToolFor(entry.id);
  return (
    <button
      type="button"
      className={`website-directory-quick-card${primary ? " is-primary" : ""}`}
      data-site-id={entry.id}
      onClick={onOpen}
    >
      <span className="website-directory-quick-top">
        <WebsiteMark entry={entry} className="is-quick" />
        <span>{WEBSITE_CATEGORY_LABELS[entry.category]}</span>
      </span>
      <span className="website-directory-quick-copy">
        <strong>{entry.name}</strong>
        {primary ? (
          <span className="website-directory-quick-action">继续工作 <ArrowRightOutlined aria-hidden="true" /></span>
        ) : (
          <small title={tool?.label}>{tool?.label || hostnameOf(entry.url)}</small>
        )}
      </span>
      {!primary && <ExportOutlined className="website-directory-quick-external" aria-hidden="true" />}
    </button>
  );
}

export function WebsiteDirectoryPage() {
  const navigate = useNavigate();
  const session = useOptionalIdentity();
  const userId = session?.identity?.userId ?? "local";
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [notice, setNotice] = useState("");
  const [recent, setRecent] = useState<RecentWebsite[]>(() => readRecentWebsites(userId));
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setRecent(readRecentWebsites(userId));
  }, [userId]);

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
  }, []);

  const showNotice = (message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice("");
    }, NOTICE_DURATION_MS);
  };

  const rememberRecent = (siteId: string) => {
    const next = [
      { id: siteId, openedAt: Date.now() },
      ...recent.filter(item => item.id !== siteId),
    ].slice(0, RECENT_LIMIT);
    setRecent(next);
    try {
      window.localStorage.setItem(recentStorageKey(userId), JSON.stringify(next));
    } catch {
      // Local history is optional; opening the site remains the primary action.
    }
  };

  const openWebsite = async (entry: WebsiteEntry) => {
    setNotice("");
    try {
      const result: unknown = await window.api.invoke(WEBSITE_BROWSER_CHANNELS.open, {
        siteId: entry.id,
        bounds: { x: 0, y: 0, width: 0, height: 0 },
      });
      if (!result || typeof result !== "object" || !("ok" in result)) {
        rememberRecent(entry.id);
        void navigate({ to: "/leads/browser/$siteId", params: { siteId: entry.id } });
        return;
      }
      const outcome = result as {
        ok: boolean;
        error?: { code?: string; message?: string };
      };
      if (!outcome.ok) {
        showNotice(outcome.error?.code === "TAB_LIMIT"
          ? TAB_LIMIT_MESSAGE
          : outcome.error?.message || "无法打开网站");
        return;
      }
      rememberRecent(entry.id);
      void navigate({ to: "/leads/browser/$siteId", params: { siteId: entry.id } });
    } catch {
      // A main process without tab support may still let the browser page recover.
      rememberRecent(entry.id);
      void navigate({ to: "/leads/browser/$siteId", params: { siteId: entry.id } });
    }
  };

  const entries = useMemo(
    () => searchWebsites(WEBSITE_CATALOG, query, category === "all" ? undefined : category),
    [category, query],
  );
  const recentEntries = recent
    .map(item => ({ item, entry: WEBSITE_CATALOG.find(entry => entry.id === item.id) }))
    .filter((row): row is { item: RecentWebsite; entry: WebsiteEntry } => !!row.entry);
  const browsingHome = !query.trim() && category === "all";

  return (
    <section className="website-directory leads-fluent">
      <header className="website-directory-header">
        <div className="website-directory-title">
          <h1>外贸导航</h1>
          <span>{WEBSITE_CATALOG.length} 个工作入口</span>
        </div>
        <label className="website-directory-search">
          <SearchOutlined aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="搜索网站、别名或域名"
            aria-label="搜索网站"
          />
          <span className="website-directory-keycap">Ctrl K</span>
        </label>
      </header>

      {notice && (
        <p className="website-directory-notice" role="status">{notice}</p>
      )}

      <nav className="website-directory-categories" aria-label="网站分类">
        {CATEGORY_FILTERS.map(item => (
          <button
            key={item.key}
            type="button"
            className={item.key === category ? "is-active" : undefined}
            aria-pressed={item.key === category}
            onClick={() => setCategory(item.key)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {browsingHome ? (
        <div className="website-directory-layout">
          <main className="website-directory-main">
            <section className="website-directory-section">
              <div className="website-directory-section-head">
                <h2>常用入口</h2>
                <span>固定最常用的网站</span>
              </div>
              <div className="website-directory-quick-grid">
                {QUICK_WEBSITES.map((entry, index) => (
                  <QuickWebsite
                    key={entry.id}
                    entry={entry}
                    primary={index === 0}
                    onOpen={() => void openWebsite(entry)}
                  />
                ))}
              </div>
            </section>

            <section className="website-directory-section">
              <div className="website-directory-section-head">
                <h2>按业务查找</h2>
                <span>{CATEGORY_GROUPS.length} 个分类</span>
              </div>
              <div className="website-directory-groups" aria-label="网站列表">
                {CATEGORY_GROUPS.map(group => (
                  <section
                    key={group.category}
                    className="website-directory-group"
                    data-category={group.category}
                  >
                    <div className="website-directory-group-head">
                      <span>{group.label}</span>
                      <button type="button" onClick={() => setCategory(group.category)}>
                        {group.entries.length} 个 <ArrowRightOutlined aria-hidden="true" />
                      </button>
                    </div>
                    <div className="website-directory-group-list">
                      {group.entries.map(entry => (
                        <WebsiteCard key={entry.id} entry={entry} onOpen={() => void openWebsite(entry)} />
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            </section>
          </main>

          <aside className="website-directory-side">
            <section className="website-directory-side-panel">
              <div className="website-directory-section-head">
                <h2>最近打开</h2>
                <ClockCircleOutlined aria-hidden="true" />
              </div>
              {recentEntries.length > 0 ? (
                <div className="website-directory-recent-list">
                  {recentEntries.map(({ item, entry }) => (
                    <button key={entry.id} type="button" onClick={() => void openWebsite(entry)}>
                      <WebsiteMark entry={entry} />
                      <span><strong>{entry.name}</strong><small>{WEBSITE_CATEGORY_LABELS[entry.category]}</small></span>
                      <time dateTime={new Date(item.openedAt).toISOString()}>{recentTimeLabel(item.openedAt)}</time>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="website-directory-recent-empty">打开网站后显示在这里</p>
              )}
            </section>

            <section className="website-directory-side-panel">
              <div className="website-directory-section-head">
                <h2>全部分类</h2>
                <span>{WEBSITE_CATEGORIES.length} 组</span>
              </div>
              <div className="website-directory-category-index">
                {CATEGORY_GROUPS.map(group => (
                  <button key={group.category} type="button" data-category={group.category} onClick={() => setCategory(group.category)}>
                    <i aria-hidden="true" />
                    <span>{group.label}</span>
                    <span>{group.entries.length}</span>
                  </button>
                ))}
              </div>
            </section>
          </aside>
        </div>
      ) : entries.length > 0 ? (
        <div className="website-directory-grid is-results" aria-label="网站列表">
          {entries.map(entry => (
            <WebsiteCard
              key={entry.id}
              entry={entry}
              onOpen={() => void openWebsite(entry)}
            />
          ))}
        </div>
      ) : (
        <div className="website-directory-empty" role="status">没有找到匹配的网站</div>
      )}
    </section>
  );
}
