import { useExport } from "../../features/useExport";
import CommandResult from "../../features/CommandResult";
import { t, useLanguage } from "../../lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import {
  useLabels,
  useNote,
  useSearch,
  useSettled,
  useWorkspaceRole,
} from "../../lib";
import { openComposer } from "../../lib/composer";
import { Icon } from "./Icon";
import { PaletteCommands, type CommandOrigin } from "../../features/Slots";
import { fold, noteSummary } from "../../lib/text";

const searchDelay = 220;

export function Palette({
  onClose,
  onHelp,
  noteId,
  initialResult,
  initialOrigin,
  restoreFocus,
  instant = false,
}: {
  onClose: () => void;
  onHelp?: () => void;
  noteId?: string;
  initialResult?: unknown;
  initialOrigin?: CommandOrigin;
  restoreFocus?: HTMLElement | null;
  /** Opened from the keyboard: no entrance motion (03 §9.1). */
  instant?: boolean;
}) {
  const language = useLanguage();
  const role = useWorkspaceRole();
  const canEdit = role !== "viewer";
  const note = useNote(noteId ?? "");
  const download = useExport(onClose);
  const [query, setQuery] = useState("");
  const [settledQuery, setSettledQuery] = useState("");
  const [result, setResult] = useState<unknown>(initialResult ?? null);
  const [origin, setOrigin] = useState(initialOrigin);
  // The highlighted row itself, not its place, so it stays highlighted when rows arrive above it.
  const [active, setActive] = useState<HTMLElement | null>(null);
  const [location, navigate] = useLocation();
  // Any navigation closes the palette, including links inside plugin results.
  const openedAt = useRef(location);
  useEffect(() => {
    if (location !== openedAt.current) onClose();
  }, [location]);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const labels = useLabels();
  const keyword = query.trim();
  const searchReady = !!keyword && keyword === settledQuery && !result;
  useEffect(() => {
    if (!keyword || result) return;
    const timer = window.setTimeout(
      () => setSettledQuery(keyword),
      searchDelay,
    );
    return () => window.clearTimeout(timer);
  }, [keyword, result]);
  const results = useSearch(
    searchReady ? keyword : "",
    { mode: "keyword", limit: 6 },
    searchReady,
  );
  // Offline the next search waits for the connection, and old notes would pass for its answer.
  const searching =
    !!keyword &&
    !result &&
    (!searchReady || (results.isPending && results.fetchStatus !== "paused"));
  const notes = useSettled(
    searchReady
      ? (results.data?.pages.flatMap((page) => page.hits).slice(0, 6) ?? [])
      : [],
    searching,
  );
  const labelQuery = fold(keyword.replace(/^#/, "").trim());
  const matchingLabels = (labels.data?.labels ?? [])
    .map((label) => {
      const path = fold(label.path);
      const rank =
        path === labelQuery
          ? 0
          : `/${path}`.includes(`/${labelQuery}`)
            ? 1
            : path.includes(labelQuery)
              ? 2
              : 3;
      return { ...label, rank };
    })
    .filter((label) => label.rank < 3)
    .sort((a, b) => a.rank - b.rank || (labelQuery ? b.count - a.count : 0))
    .slice(0, 4);
  const words = fold(keyword);
  const matches = (label: string) => fold(label).includes(words);
  const searchStatus =
    !searchReady || results.error || notes.length
      ? ""
      : results.isPending
        ? t("search.searching_your_notes")
        : t("palette.no_notes_match_this_search");
  // Rows come from this file and from plugin commands, so selection works on the DOM.
  const rows = () => [
    ...(list.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ??
      []),
  ];
  function paint(highlighted: HTMLElement | null) {
    const all = rows();
    all.forEach((row, at) => {
      row.id = "palette-option-" + at;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(row === highlighted));
      row.tabIndex = -1;
    });
    const current = all.find((row) => row === highlighted);
    current?.scrollIntoView?.({ block: "nearest" });
    if (current)
      input.current?.setAttribute("aria-activedescendant", current.id);
    else input.current?.removeAttribute("aria-activedescendant");
  }
  useLayoutEffect(() => {
    paint(active);
    // Plugin rows can arrive after this render; they are options too.
    const observer = new MutationObserver(() => paint(active));
    if (list.current)
      observer.observe(list.current, { childList: true, subtree: true });
    return () => observer.disconnect();
  });
  useEffect(() => {
    const search = list.current?.querySelector<HTMLElement>(
      "[data-search-query]",
    );
    setActive(query.trim() ? (search ?? rows()[0] ?? null) : null);
  }, [query]);
  useEffect(() => {
    const previous = restoreFocus ?? (document.activeElement as HTMLElement);
    if (!initialResult) input.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  const dismissResult = () => {
    setResult(null);
    input.current?.focus();
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") {
        // This Escape cancels an input method's composition, not the palette.
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        if (result) dismissResult();
        else onClose();
      }
      if (e.key === "Tab") {
        const dialog = input.current?.closest("[role=dialog]");
        const controls = [
          ...(dialog?.querySelectorAll<HTMLElement>(
            'input:not([type="hidden"]):enabled,button:enabled,a[href],select:enabled,textarea:enabled,summary',
          ) ?? []),
        ].filter(
          (control) => control.tabIndex >= 0 && control.getClientRects().length,
        );
        const ordered = e.shiftKey ? controls.reverse() : controls;
        const from = document.activeElement;
        const direction = e.shiftKey
          ? Node.DOCUMENT_POSITION_PRECEDING
          : Node.DOCUMENT_POSITION_FOLLOWING;
        const next = ordered.find(
          (control) =>
            from && from.compareDocumentPosition(control) & direction,
        );
        e.preventDefault();
        (next ?? ordered[0])?.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
    };
  }, [onClose, result]);
  function go(path: string) {
    onClose();
    navigate(path);
  }
  const actions: { label: string; keys?: string; run: () => void }[] = [
    ...(canEdit
      ? [
          {
            label: t("app.new_note"),
            keys: "n",
            run: () => {
              onClose();
              openComposer(location, navigate);
            },
          },
        ]
      : []),
    { label: t("palette.go_to_archive"), run: () => go("/archive") },
    { label: t("app.go_to_trash"), keys: "g t", run: () => go("/trash") },
    {
      label: t("app.settings"),
      keys: "g s",
      run: () => go("/settings/appearance"),
    },
    { label: t("settingsdata.export_notes"), run: () => void download.start() },
    ...(onHelp
      ? [
          {
            label: t("app.keyboard_shortcuts"),
            keys: "?",
            run: () => {
              onClose();
              onHelp();
            },
          },
        ]
      : []),
  ].filter((action) => matches(action.label));
  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className={"palette" + (instant ? "" : " enter")}
        role="dialog"
        aria-modal="true"
        aria-label={t("app.search_and_commands")}
      >
        <div className="palette-head">
          <input
            ref={input}
            type="search"
            role="combobox"
            aria-expanded={!result}
            aria-label={t("app.search_and_commands")}
            aria-autocomplete={result ? undefined : "list"}
            aria-controls={result ? undefined : "palette-options"}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("app.search_and_commands")}
            title={t("palette.search_notes_labels_and_actions")}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (result) return;
              const all = rows();
              const count = all.length;
              const index = active ? all.indexOf(active) : -1;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (!count) return;
                const step = e.key === "ArrowDown" ? 1 : -1;
                setActive(
                  all[
                    index < 0 && step < 0
                      ? count - 1
                      : (index + step + count) % count
                  ],
                );
              } else if (e.key === "Enter") {
                e.preventDefault();
                all[index]?.click();
              }
            }}
          />
          <button
            className="button"
            aria-label={t("palette.close_search_and_commands")}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </div>
        {result ? (
          <div className="palette-group">
            <CommandResult
              value={result}
              origin={origin}
              onOpenNote={onClose}
              surroundingTitle={query}
              onDismiss={
                result === true && origin?.plugin === "links"
                  ? onClose
                  : dismissResult
              }
            />
          </div>
        ) : (
          <div
            ref={list}
            id="palette-options"
            role="listbox"
            aria-label={t("palette.results")}
            onMouseMove={(e) => {
              const row = (e.target as HTMLElement).closest("button");
              if (row && row !== active && rows().includes(row)) {
                setActive(row);
              }
            }}
          >
            {role === "owner" && (
              <PaletteCommands
                query={query}
                noteId={noteId}
                note={note.data}
                onNavigate={onClose}
                onResult={(value, context) => {
                  setResult(value);
                  setOrigin(context);
                }}
              />
            )}
            {keyword && (
              <div className="palette-group">
                <button
                  className="palette-row"
                  data-search-query
                  onClick={() => go("/search?q=" + encodeURIComponent(keyword))}
                >
                  <span>
                    {t("palette.search_for")}
                    <q>{keyword}</q>
                  </span>
                </button>
              </div>
            )}
            {canEdit && noteId && matches(t("editor.edit_note")) && (
              <div
                className="palette-group"
                role="group"
                aria-label={t("palette.this_note")}
              >
                <div className="overline" aria-hidden="true">
                  {t("palette.this_note")}
                </div>
                <button
                  className="palette-row"
                  onClick={() => {
                    onClose();
                    document
                      .querySelector<HTMLButtonElement>(
                        ".note-header button[data-edit-note]",
                      )
                      ?.click();
                  }}
                >
                  {t("editor.edit_note")}
                  <kbd>{t("palette.e")}</kbd>
                </button>
              </div>
            )}
            {keyword && (
              <div
                className="palette-group"
                role="group"
                aria-label={t("review.notes")}
                aria-busy={searching}
              >
                <div className="overline" aria-hidden="true">
                  {t("review.notes")}
                </div>
                <p className="palette-status" role="status">
                  {searchStatus}
                </p>
                {searchReady && results.error && (
                  <p className="palette-status error" role="alert">
                    {results.error.message}
                  </p>
                )}
                {notes.map((note) => {
                  const { name, excerpt } = noteSummary(note);
                  return (
                    <button
                      className="palette-row palette-note"
                      key={note.id}
                      onClick={() => go("/n/" + note.id)}
                    >
                      <span>{name || t("vocabulary.untitled_note")}</span>
                      <time dateTime={note.created_at}>
                        {new Date(note.created_at).toLocaleDateString(
                          language,
                          {
                            dateStyle: "medium",
                          },
                        )}
                      </time>
                      {excerpt && (
                        <span className="palette-excerpt">{excerpt}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {matchingLabels.length > 0 && (
              <div
                className="palette-group"
                role="group"
                aria-label={t("app.labels")}
              >
                <div className="overline" aria-hidden="true">
                  {t("app.labels")}
                </div>
                {matchingLabels.map((label) => (
                  <button
                    className="palette-row"
                    key={label.path}
                    onClick={() => go("/l/" + label.path)}
                  >
                    #{label.path}
                    <span className="muted">{label.count}</span>
                  </button>
                ))}
              </div>
            )}
            {download.progress}
            {actions.length > 0 && (
              <div
                className="palette-group"
                role="group"
                aria-label={t("palette.actions")}
              >
                <div className="overline" aria-hidden="true">
                  {t("palette.actions")}
                </div>
                {actions.map((action) => (
                  <button
                    className="palette-row"
                    key={action.label}
                    onClick={action.run}
                  >
                    {action.label}
                    {action.keys && <kbd>{action.keys}</kbd>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <footer className="palette-footer">
          {result
            ? t("palette.esc_to_go_back")
            : t("palette.to_choose_to_open_esc_to_close")}
        </footer>
      </section>
    </div>
  );
}
