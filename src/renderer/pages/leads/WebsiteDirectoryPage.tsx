import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { SearchOutlined } from "@ant-design/icons";
import {
  WEBSITE_CATALOG,
  WEBSITE_CATEGORIES,
  WEBSITE_CATEGORY_LABELS,
  searchWebsites,
  type WebsiteCategory,
  type WebsiteEntry,
} from "../../../shared/websites";
import "./leads.css";

type CategoryFilter = WebsiteCategory | "all";

const CATEGORY_FILTERS: ReadonlyArray<{ key: CategoryFilter; label: string }> = [
  { key: "all", label: "全部" },
  ...WEBSITE_CATEGORIES.map(category => ({ key: category, label: WEBSITE_CATEGORY_LABELS[category] })),
];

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

export function WebsiteDirectoryPage() {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");

  const entries = useMemo(
    () => searchWebsites(WEBSITE_CATALOG, query, category === "all" ? undefined : category),
    [category, query],
  );

  return (
    <section className="website-directory">
      <header className="website-directory-header">
        <h1>外贸导航</h1>
        <label className="website-directory-search">
          <SearchOutlined aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="搜索网站、别名或域名"
            aria-label="搜索网站"
          />
        </label>
      </header>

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

      {entries.length > 0 ? (
        <div className="website-directory-grid" aria-label="网站列表">
          {entries.map(entry => (
            <button
              key={entry.id}
              type="button"
              className="website-directory-card"
              data-category={entry.category}
              onClick={() => void navigate({ to: "/leads/browser/$siteId", params: { siteId: entry.id } })}
            >
              <span className="website-directory-mark" aria-hidden="true">{firstGlyph(entry)}</span>
              <span className="website-directory-copy">
                <span className="website-directory-name">{entry.name}</span>
                <span className="website-directory-host">{hostnameOf(entry.url)}</span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="website-directory-empty" role="status">没有找到匹配的网站</div>
      )}
    </section>
  );
}
