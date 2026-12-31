import { t, useLanguage } from "../lib/i18n";
import { memo, useEffect, useRef, useState } from "react";
import { useLocation, useSearch as useLocationSearch } from "wouter";
import { useManifest, useOwner, useSearch, useSettled } from "../lib";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { SearchResultBody } from "../features/SearchResultBody";
import { Loading } from "../components/core/PageState";
import { NoteCard } from "../components/core/NoteCard";
import type { Note } from "../lib/types";
import { SavedSearches } from "../features/SavedSearches";
import { Icon } from "../components/core/Icon";

import { terms, highlight } from "../features/LibraryMatches";
import styles from "../features/Library.module.css";

const LIMIT = 500;

// The API uses inclusive UTC calendar dates, including across month boundaries.
function dateRange(start: number | "month", end: number) {
  const now = Date.now();
  const day = (offset: number) =>
    new Date(now + offset * 86400000).toISOString().slice(0, 10);
  const to = day(end);
  return { from: start === "month" ? to.slice(0, 8) + "01" : day(start), to };
}

/** Every key typed renders the page; a hit changes only with its note or the search. */
const SearchHitCard = memo(function SearchHitCard({
  note,
  submitted,
}: {
  note: Note;
  submitted: string;
}) {
  const words = terms(submitted);
  return (
    <NoteCard
      note={note}
      searchPreview={{
        title: highlight(note.title, words),
        render: (body, onCheckbox) => (
          <SearchResultBody
            note={note}
            words={words}
            body={body}
            onCheckbox={onCheckbox}
          />
        ),
        meaning: note.match === "meaning",
      }}
    />
  );
});
export default function SearchPage() {
  useLanguage();
  const [, navigate] = useLocation();
  const address = useLocationSearch();
  const [temporary, setTemporary] = useState<string | null>(null);
  const owner = useOwner();
  const manifest = useManifest();
  const sources = manifest.data?.plugins.some(
    (p) => (!p.state || p.state === "enabled") && p.contributes?.search_source,
  );
  const params = new URLSearchParams(temporary ?? address);
  const [q, setQ] = useState(params.get("q") ?? "");
  const submitted = params.get("q") ?? "";
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const archived = params.get("archived") === "1";
  const recent = params.get("sort") === "recent";
  const badDates = !!from && !!to && from > to;
  const days =
    from && to ? 1 + (Date.parse(to) - Date.parse(from)) / 86400000 : 0;
  const filtersRef = useRef<HTMLDetailsElement>(null);
  const count = Number(!!(from || to)) + Number(archived) + Number(recent);
  useDocumentTitle(
    temporary === null && submitted.trim()
      ? `“${submitted.trim()}” · ${t("app.search")}`
      : t("app.search"),
  );
  /** Filters live in the address, so Back, reload and shared links keep them. */
  function update(next: Record<string, string>) {
    const merged = new URLSearchParams(temporary ?? window.location.search);
    for (const [key, value] of Object.entries(next))
      if (value) merged.set(key, value);
      else merged.delete(key);
    if (temporary !== null) {
      setTemporary(merged.toString());
      return;
    }
    navigate("/search?" + merged, { replace: true, state: history.state });
  }
  // A search started elsewhere (the palette) fills the field unless it is in use.
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (document.activeElement !== field.current) setQ(submitted);
  }, [submitted]);
  // The search API counts Unicode code points.
  const queryLength = Array.from(q).length;
  const tooLong = queryLength > LIMIT;
  // Results follow typing after a short pause.
  useEffect(() => {
    if (q === submitted || tooLong) return;
    const timer = setTimeout(() => update({ q }), 300);
    return () => clearTimeout(timer);
  }, [q, submitted, temporary]);
  useEffect(() => {
    if (badDates && filtersRef.current) filtersRef.current.open = true;
  }, [badDates]);
  const validSearch =
    !badDates &&
    (submitted === q ? !tooLong : Array.from(submitted).length <= LIMIT);
  const unsupported =
    tooLong ||
    badDates ||
    Array.from(params.keys()).some(
      (key) =>
        !["q", "from", "to", "archived", "sort"].includes(key) ||
        params.getAll(key).length > 1 ||
        (key === "sort" &&
          !["recent", "relevance"].includes(params.get(key)!)) ||
        (key === "archived" && !["0", "1"].includes(params.get(key)!)),
    );
  const enabled = validSearch && !!submitted.trim();
  const filters = {
    from: from || undefined,
    to: to || undefined,
    include_archived: archived,
    sort: recent ? ("recent" as const) : ("relevance" as const),
    limit: 50,
  };
  const keyword = useSearch(
    submitted,
    { ...filters, mode: "keyword" },
    validSearch,
  );
  const hybrid = useSearch(
    submitted,
    { ...filters, mode: "hybrid" },
    enabled && !!sources,
  );
  const semantic = sources ? hybrid.data?.pages[0]?.semantic : undefined;
  const searchKey = JSON.stringify([submitted, from, to, archived, recent]);
  const [interaction, setInteraction] = useState({
    key: "",
    hold: false,
    accepted: false,
  });
  const holding =
    interaction.key === searchKey && interaction.hold && !interaction.accepted;
  const shown = semantic === "on" && !holding ? hybrid : keyword;
  const holdKeyword = () => {
    if (shown === keyword)
      setInteraction({ key: searchKey, hold: true, accepted: false });
  };
  const searching = enabled && shown.isPending;
  const hits = shown.data?.pages.flatMap((page) => page.hits) ?? [];
  // Offline the next search waits for the connection, and old results would pass for its answer.
  const loading = searching && shown.fetchStatus !== "paused";
  const all = useSettled(hits, loading);
  const resultCount = useSettled(
    {
      key: searchKey,
      text:
        enabled && !shown.isPending && !shown.error
          ? t(shown.hasNextPage ? "search.found_more" : "search.found", {
              count: hits.length,
            })
          : "",
    },
    loading,
  );
  return (
    <>
      <h1 className="page-title">{t("search.search_your_notes")}</h1>
      <form
        className="search-form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (!tooLong) update({ q });
        }}
      >
        <div className="row">
          <div className={styles.query}>
            <input
              ref={field}
              className="field"
              type="search"
              autoComplete={temporary === null ? undefined : "off"}
              aria-label={t("search.search_notes")}
              aria-invalid={tooLong || undefined}
              aria-describedby={tooLong ? "search-too-long" : undefined}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              autoFocus
              placeholder={t("search.a_word_a_phrase_a_label")}
            />
            {!!q && (
              <button
                className="button"
                type="button"
                aria-label={t("library.clear")}
                onClick={() => {
                  setQ("");
                  update({ q: "" });
                  field.current?.focus();
                }}
              >
                ×
              </button>
            )}
          </div>
          <button disabled={tooLong} className="button primary">
            {t("app.search")}
          </button>
        </div>
        <label>
          <input
            type="checkbox"
            checked={temporary !== null}
            onChange={(e) => {
              setTemporary(e.target.checked ? "" : null);
              setQ("");
              navigate("/search", { replace: true, state: history.state });
            }}
          />
          {t("search.temporary")}
        </label>
        {temporary !== null && (
          <p className="muted">{t("search.temporaryHint")}</p>
        )}
        {queryLength >= 450 && !tooLong && (
          <small className="muted">
            {queryLength} / {LIMIT}
          </small>
        )}
        {tooLong && (
          <p id="search-too-long" className="error" role="alert">
            {t("search.too_long", { limit: LIMIT, count: queryLength })}
          </p>
        )}
        <details className="search-filter-disclosure" ref={filtersRef}>
          <summary className="button">
            <Icon name="tune" />
            {t(count ? "search.filters_active" : "search.filters", { count })}
            <Icon name="chevron" />
          </summary>
          <div className="search-filters">
            <div className={styles.actions}>
              <small className={styles.calendar}>{t("library.utc")}</small>
              {(
                [
                  ["notecard.yesterday", -1, -1],
                  ["library.month", "month", 0],
                  ["notecard.today", 0, 0],
                  ["library.week", -6, 0],
                  ["library.thirty", -29, 0],
                ] as const
              ).map(([label, start, end]) => {
                const range = dateRange(start, end);
                return (
                  <button
                    key={label}
                    type="button"
                    className="button"
                    aria-pressed={from === range.from && to === range.to}
                    onClick={() => update(dateRange(start, end))}
                  >
                    {t(label)}
                  </button>
                );
              })}
              {from && (
                <button
                  type="button"
                  className="button"
                  onClick={() => update({ from: "" })}
                >
                  {t("library.start")}
                </button>
              )}
              {to && (
                <button
                  type="button"
                  className="button"
                  onClick={() => update({ to: "" })}
                >
                  {t("library.end")}
                </button>
              )}
              {days > 0 && (
                <small>
                  {t("library.days")} · {days}
                </small>
              )}
            </div>
            <label className="date-filter">
              {t("search.from")}
              <input
                className="field"
                aria-label={t("search.from_date")}
                type="date"
                value={from}
                max={to || undefined}
                aria-invalid={badDates || undefined}
                aria-describedby={badDates ? "search-dates" : undefined}
                onChange={(e) => update({ from: e.target.value })}
              />
            </label>
            <label className="date-filter">
              {t("search.to")}
              <input
                className="field"
                aria-label={t("search.to_date")}
                type="date"
                value={to}
                min={from || undefined}
                aria-invalid={badDates || undefined}
                aria-describedby={badDates ? "search-dates" : undefined}
                onChange={(e) => update({ to: e.target.value })}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={archived}
                onChange={(e) =>
                  update({ archived: e.target.checked ? "1" : "" })
                }
              />
              {t("search.include_archive")}
            </label>
            <label>
              <input
                type="checkbox"
                checked={recent}
                onChange={(e) =>
                  update({ sort: e.target.checked ? "recent" : "" })
                }
              />
              {t("search.newest_first")}
            </label>
            {badDates && (
              <p id="search-dates" className="error" role="alert">
                {t("search.the_start_date_is_after_the_end_date")}{" "}
                <button
                  type="button"
                  className="button"
                  onClick={() => update({ from: to, to: from })}
                >
                  {t("library.swap")}
                </button>
              </p>
            )}
            {count > 0 && (
              <button
                type="button"
                className="button search-clear-filters"
                onClick={() => {
                  filtersRef.current?.querySelector("summary")?.focus();
                  update({ from: "", to: "", archived: "", sort: "" });
                }}
              >
                {t("search.clear_filters")}
              </button>
            )}
          </div>
        </details>
      </form>
      {owner && temporary === null && (
        <SavedSearches
          unsupported={unsupported}
          key={owner}
          search={new URLSearchParams({
            ...Object.fromEntries(params),
            q,
          }).toString()}
        />
      )}
      {holding && semantic === "on" && (
        <button
          className="button"
          onClick={() =>
            setInteraction({ key: searchKey, hold: false, accepted: true })
          }
        >
          {t("search.update_meaning")}
        </button>
      )}
      {!submitted.trim() && (
        <p className="page-status">
          {t("search.search_for_a_word_a_phrase_or_a")}
        </p>
      )}
      {searching && !all.length && (
        <Loading query={shown}>{t("search.searching_your_notes")}</Loading>
      )}
      {shown.error && (
        <p className="error" role="alert">
          {shown.error.message}{" "}
          <button className="button" onClick={() => void shown.refetch()}>
            {t("app.try_again")}
          </button>
        </p>
      )}
      {semantic === "unavailable" && !shown.error && (
        <p className="muted" role="status">
          {t("search.similar_meaning_is_unavailable_showing_keyword_matches")}
        </p>
      )}
      {enabled && !shown.isPending && !all.length && !shown.error && (
        <div className="empty">
          <h2>{t("search.no_results", { query: submitted.trim() })}</h2>
          <p>{t("search.try_fewer_words_search_ignores_accents_so_perche")}</p>
          {!archived && (
            <button
              className="button"
              onClick={() => update({ archived: "1" })}
            >
              {t("search.include_archive")}
            </button>
          )}
          {(from || to) && (
            <button
              className="button"
              onClick={() => update({ from: "", to: "" })}
            >
              {t("library.widen")}
            </button>
          )}
        </div>
      )}
      <p
        className={all.length && resultCount.text ? "search-count" : "sr-only"}
        role="status"
      >
        {/* A new search is announced even when it finds as many notes. */}
        <span key={resultCount.key}>{resultCount.text}</span>
      </p>
      <div
        className="search-results"
        aria-busy={loading}
        onFocusCapture={holdKeyword}
        onPointerDownCapture={holdKeyword}
      >
        {all.map((note) => (
          <SearchHitCard key={note.id} note={note} submitted={submitted} />
        ))}
      </div>
      {shown.hasNextPage && (
        <button
          className="button load-more"
          onClick={() => void shown.fetchNextPage()}
          disabled={shown.isFetchingNextPage}
        >
          {shown.isFetchingNextPage
            ? t("search.loading_more_results")
            : t("search.load_more_results")}
        </button>
      )}
    </>
  );
}
