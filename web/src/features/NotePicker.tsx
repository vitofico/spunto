import { useEffect, useId, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { getLanguage, t, useLanguage } from "../lib/i18n";
import { searchExcerpt } from "../lib/searchExcerpt";
import type { Note } from "../lib/types";
import { terms, highlight } from "./LibraryMatches";
import library from "./Library.module.css";
import styles from "./Feature.module.css";

export function NotePicker({
  exclude,
  action,
  busy,
  onSelect,
  onSelectMany,
  maxSelection = 1,
  onCancel,
}: {
  exclude: readonly string[];
  action: string;
  busy: boolean;
  onSelect?: (note: Note) => void;
  onSelectMany?: (notes: Note[]) => void;
  maxSelection?: number;
  onCancel?: () => void;
}) {
  useLanguage();
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<{ id: string; version: number }>();
  const [batch, setBatch] = useState<Note[]>([]);
  const id = useId();
  const current = input.trim() === query;
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 250);
    return () => clearTimeout(timer);
  }, [input]);
  const notes = useInfiniteQuery({
    queryKey: ["note-picker", query],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      api.search(
        query,
        {
          mode: "keyword",
          sort: query ? "relevance" : "recent",
          include_archived: true,
          limit: 12,
          cursor: pageParam,
        },
        signal,
      ),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    enabled: current,
    retry: false,
  });
  const choices = current
    ? (notes.data?.pages ?? []).flatMap((page) =>
        page.hits.filter((note) => !exclude.includes(note.id)),
      )
    : [];
  const words = terms(query);
  const target = choices.find(
    (note) => note.id === selected?.id && note.version === selected.version,
  );
  // Chosen notes stay usable when only another page failed; a batch needs no list at all.
  const blocked = !onSelectMany && notes.isError && !notes.isFetchNextPageError;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || blocked) return;
        if (onSelectMany) {
          if (batch.length) onSelectMany(batch);
          setBatch([]);
        } else if (target) onSelect?.(target);
      }}
    >
      <label htmlFor={id}>{t("notepicker.search")}</label>
      <div className={library.query}>
        <input
          id={id}
          type="search"
          className="field"
          autoComplete="off"
          autoFocus
          disabled={busy}
          value={input}
          onChange={(event) => {
            if (Array.from(event.target.value).length > 500) return;
            setInput(event.target.value);
            setSelected(undefined);
          }}
        />
        {input && (
          <button
            disabled={busy}
            type="button"
            aria-label={t("library.clear")}
            onClick={() => {
              setInput("");
              setSelected(undefined);
              document.getElementById(id)?.focus();
            }}
          >
            ×
          </button>
        )}
      </div>
      {onSelectMany && (
        <div>
          <small role="status">
            {t("library.selected")} · {batch.length} / {maxSelection}
            {batch.length >= maxSelection && " · " + t("library.full")}
          </small>
          {!!batch.length && (
            <div className={library.actions}>
              {batch.map((item) => (
                <button
                  type="button"
                  disabled={busy}
                  key={item.id}
                  aria-label={t("schemaform.remove_value1", {
                    value1: item.title || t("vocabulary.untitled_note"),
                  })}
                  onClick={() =>
                    setBatch(batch.filter((note) => note.id !== item.id))
                  }
                >
                  <span className={library.short}>
                    {item.title || t("vocabulary.untitled_note")}
                  </span>{" "}
                  ×
                </button>
              ))}
              {batch.length > 1 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setBatch([])}
                >
                  {t("library.reset")}
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {(!current || notes.isPending) && (
        <p role="status">{t("timeline.loading_notes")}</p>
      )}
      {current && notes.isError && (
        <p role="alert">
          {notes.error.message}{" "}
          <button
            type="button"
            onClick={() =>
              void (notes.isFetchNextPageError
                ? notes.fetchNextPage()
                : notes.refetch())
            }
          >
            {t("app.try_again")}
          </button>
        </p>
      )}
      {current && notes.isSuccess && !choices.length && !notes.hasNextPage && (
        <p role="status">
          {query ? t("search.no_results", { query }) : t("notepicker.empty")}
        </p>
      )}
      {!!choices.length && (
        <fieldset className={styles.noteChoices} disabled={busy}>
          <legend>
            {query ? t("notepicker.matches") : t("notepicker.recent")}
          </legend>
          <small role="status">
            {t("library.loaded")} · {choices.length}
            {notes.hasNextPage ? "+" : ""}
          </small>
          {choices.map((note) => (
            <label key={note.id}>
              <input
                type={onSelectMany ? "checkbox" : "radio"}
                name={id}
                checked={
                  onSelectMany
                    ? batch.some((item) => item.id === note.id)
                    : note.id === target?.id
                }
                disabled={
                  !!onSelectMany &&
                  batch.length >= maxSelection &&
                  !batch.some((item) => item.id === note.id)
                }
                onChange={(event) => {
                  if (onSelectMany) {
                    if (event.target.checked)
                      setBatch((items) =>
                        items.length < maxSelection ? [...items, note] : items,
                      );
                    else
                      setBatch((items) =>
                        items.filter((item) => item.id !== note.id),
                      );
                  } else setSelected({ id: note.id, version: note.version });
                }}
              />
              <span>
                <strong>
                  {highlight(
                    note.title || t("vocabulary.untitled_note"),
                    words,
                  )}
                </strong>
                <small>
                  {highlight(
                    searchExcerpt(note.body, words, 150, note.title),
                    words,
                  )}
                </small>
                {note.archived && <small>{t("slots.archived")}</small>}
                {!!note.labels?.length && (
                  <small>
                    {note.labels
                      .slice(0, 3)
                      .map((label) => "#" + label)
                      .join(" ")}
                  </small>
                )}
                <small>
                  {new Date(note.created_at).toLocaleString(getLanguage(), {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {current && notes.hasNextPage && !notes.isError && (
        <button
          type="button"
          disabled={busy || notes.isFetching}
          onClick={() => void notes.fetchNextPage()}
        >
          {t("search.load_more_results")}
        </button>
      )}
      <div className={styles.row}>
        <button
          className="primary"
          disabled={(onSelectMany ? !batch.length : !target) || busy || blocked}
        >
          {busy ? t("app.saving") : action}
        </button>
        {onCancel && (
          <button type="button" disabled={busy} onClick={onCancel}>
            {t("profilepanel.cancel")}
          </button>
        )}
      </div>
    </form>
  );
}
