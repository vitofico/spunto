import { useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { useLabels } from "../../lib";
import { t } from "../../lib/i18n";
import { fold, labelKey } from "../../lib/text";
import { Icon } from "./Icon";

export function browseLabels<T extends { path: string; count: number }>(
  labels: T[],
  query: string,
  popular: boolean,
) {
  const terms = fold(query.trim().replace(/^#/, ""))
    .split(/\s+/)
    .filter(Boolean);
  const matches = terms.length
    ? labels.filter(({ path }) => {
        const value = fold(path);
        return terms.every((term) => value.includes(term));
      })
    : labels;
  if (popular) return [...matches].sort((a, b) => b.count - a.count);
  if (!terms.length) return matches;
  const shown = new Set<string>();
  for (const { path } of matches) {
    const parts = labelKey(path).split("/");
    while (parts.length) {
      shown.add(parts.join("/"));
      parts.pop();
    }
  }
  return labels.filter((label) => shown.has(labelKey(label.path)));
}

export function LabelBrowser({
  close,
  active,
}: {
  close: () => void;
  active: string;
}) {
  const labels = useLabels();
  const selected = labelKey(active);
  const [query, setQuery] = useState("");
  const [popular, setPopular] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const rows = useMemo(
    () => browseLabels(labels.data?.labels ?? [], query, popular),
    [labels.data, query, popular],
  );
  const clear = () => {
    setQuery("");
    input.current?.focus();
  };
  const searching = query.trim().length > 0;
  return (
    <div className="label-tree">
      <div className="overline" tabIndex={-1}>
        {t("app.labels")}
      </div>
      {!!labels.data?.labels.length && (
        <>
          <div className="label-filter">
            <input
              type="search"
              ref={input}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t("navigation.find")}
              placeholder={t("navigation.find")}
              autoComplete="off"
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  clear();
                }
              }}
            />
            {query && (
              <button
                type="button"
                aria-label={t("navigation.clear")}
                onClick={clear}
              >
                <Icon name="close" />
              </button>
            )}
          </div>
          {labels.data.labels.length > 1 && (
            <label className="label-order">
              <input
                type="checkbox"
                checked={popular}
                onChange={(event) => setPopular(event.target.checked)}
              />
              {t("navigation.popular")}
            </label>
          )}
          {searching && (
            <div role="status" className="muted">
              {rows.length
                ? t("navigation.shown", { n: rows.length })
                : t("navigation.empty")}
            </div>
          )}
        </>
      )}
      <nav aria-label={t("app.labels")}>
        {rows.map((label) => (
          <Link
            key={label.path}
            href={"/l/" + label.path}
            aria-label={`#${label.path} · ${t("count.note", { count: label.count })}`}
            onClick={() => {
              setQuery("");
              close();
            }}
            aria-current={
              selected === labelKey(label.path) ? "page" : undefined
            }
            style={{
              paddingInlineStart:
                12 +
                (popular
                  ? 0
                  : Math.min(label.path.split("/").length - 1, 4) * 12),
            }}
          >
            <span>#</span>
            <span>{popular ? label.path : label.path.split("/").at(-1)}</span>
            <span className="count">{label.count}</span>
          </Link>
        ))}
        {labels.data?.labels.length === 0 && (
          <p className="muted">{t("app.labels_appear_as_you_type_them")}</p>
        )}
        {labels.isPending && (
          <p className="muted" role="status">
            {t("app.loading_labels")}
          </p>
        )}
        {labels.error && (
          <p className="error" role="alert">
            {t("app.could_not_load_labels")}{" "}
            <button
              className="button"
              disabled={labels.isFetching}
              onClick={() => void labels.refetch()}
            >
              {t("language.retry")}
            </button>
          </p>
        )}
      </nav>
    </div>
  );
}
