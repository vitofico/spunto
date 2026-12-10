import { t, useLanguage } from "../../lib/i18n";
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, useLabels } from "../../lib";
import { formatShortcut } from "../../lib/platform";
import { Icon } from "./Icon";
import { SlashCommands } from "../../features/Slots";
import type { WritingScope } from "./WritingTray";

const DraftWriting = lazy(() => import("./WritingTray"));
export function activeLabel(body: string, caret: number) {
  return (
    /(?:^|\s)#([\p{L}\p{N}_/-]*)$/u.exec(body.slice(0, caret))?.[1] ?? null
  );
}
export function highlightedParts(body: string) {
  return body
    .split(
      /(#[\p{L}\p{N}_][\p{L}\p{N}_/-]*|`[^`\n]*`|^#{1,6}(?=\s)|\*\*|__)/gmu,
    )
    .map((text, index) => ({
      text,
      index,
      kind:
        text.startsWith("#") && !/^#+$/.test(text)
          ? "label"
          : /^(?:`|#+$|\*\*|__)/.test(text)
            ? "markup"
            : "",
    }));
}
/** Enter inside a list: the next item, or the end of the list when the item is empty. */
export function continueList(body: string, caret: number) {
  const start = body.lastIndexOf("\n", caret - 1) + 1;
  const end = body.indexOf("\n", caret);
  const line = body.slice(start, end < 0 ? body.length : end);
  const item = /^(\s*)([-*+]|(\d+)([.)]))\s+(\[[ xX]\]\s+)?/.exec(line);
  // A caret inside the marker is not a list item yet: Enter splits the line as usual.
  if (!item || caret < start + item[0].length) return null;
  if (item[0].length === line.length && caret === start + line.length)
    return { body: body.slice(0, start) + body.slice(caret), caret: start };
  const marker = item[3] ? Number(item[3]) + 1 + item[4]! : item[2];
  const next = "\n" + item[1] + marker + " " + (item[5] ? "[ ] " : "");
  return {
    body: body.slice(0, caret) + next + body.slice(caret),
    caret: caret + next.length,
  };
}
/** Where a click on rendered Markdown lands in its source text, when the browser can tell. */
export function sourceOffset(
  container: HTMLElement,
  x: number,
  y: number,
  body: string,
) {
  const point = document.caretPositionFromPoint?.(x, y);
  const range = point
    ? { node: point.offsetNode, offset: point.offset }
    : (() => {
        const legacy = document.caretRangeFromPoint?.(x, y);
        return (
          legacy && {
            node: legacy.startContainer,
            offset: legacy.startOffset,
          }
        );
      })();
  if (!range || !container.contains(range.node)) return undefined;
  const before = document.createRange();
  before.setStart(container, 0);
  before.setEnd(range.node, range.offset);
  // Rendered text is the source minus its markup, so walk the source in order.
  let at = 0;
  for (const char of before.toString()) {
    const found = body.indexOf(char, at);
    if (found < 0) return undefined;
    at = found + char.length;
  }
  return at;
}
interface Props {
  body: string;
  setBody: (body: string) => void;
  onSave: () => void;
  upload?: (file: File) => Promise<{ snippet: string }>;
  placeholder?: string;
  autoFocus?: boolean;
  compact?: boolean;
  /** Where the caret starts when the editor opens focused; the end of the text by default. */
  caret?: number;
  note?: boolean;
  busy?: boolean;
  saveDisabled?: boolean;
  captureOptions?: ReactNode;
  onRecordDecision?: () => void;
  error?: string | null;
  id?: string;
  draftEpoch?: number;
  writingScope?: WritingScope;
}
export function Editor({
  body,
  setBody,
  onSave,
  upload,
  placeholder = t("editor.what_s_on_your_mind"),
  autoFocus = false,
  compact = false,
  caret: initialCaret,
  note = false,
  busy = false,
  saveDisabled = false,
  captureOptions,
  onRecordDecision,
  error,
  id = "composer",
  draftEpoch,
  writingScope,
}: Props) {
  useLanguage();
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const uploadEpoch = useRef(0);
  const placement = useRef<{
    text: string;
    start: number;
    end: number;
    direction: HTMLTextAreaElement["selectionDirection"];
  } | null>(null);
  const listId = useId();
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [caret, setCaret] = useState(body.length);
  const [writingAnchor, setWritingAnchor] = useState<HTMLSpanElement | null>(
    null,
  );
  const [selected, setSelected] = useState(0);
  // Autocomplete waits for typing, so opening a note that ends in a label shows no popup.
  const [dismissed, setDismissed] = useState(true);
  const labels = useLabels();
  const prefix = dismissed ? null : activeLabel(body, caret);
  const known = (labels.data?.labels ?? []).filter(
    (l) =>
      prefix !== null && l.path.toLowerCase().startsWith(prefix.toLowerCase()),
  );
  const options = [
    ...known.slice(0, 6).map((l) => ({ path: l.path, fresh: false })),
    ...(prefix &&
    !/\/$/.test(prefix) &&
    !known.some((l) => l.path.toLowerCase() === prefix.toLowerCase())
      ? [{ path: prefix, fresh: true }]
      : []),
  ];
  const open = prefix !== null && options.length > 0;
  const active = Math.min(selected, options.length - 1);
  const slash = /^\/([^\n]*)$/.exec(
    body.slice(0, caret).split("\n").at(-1) ?? "",
  )?.[1];
  // The composer gives each capture away at once, so only a note editor ever shows "Saving…".
  const saving = note && busy;
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    const resize = () => {
      el.style.height = "auto";
      el.style.height =
        Math.max(note ? 280 : compact ? 48 : 114, el.scrollHeight) + "px";
    };
    resize();
    if (compact && window.ResizeObserver) {
      const observer = new ResizeObserver(() => requestAnimationFrame(resize));
      observer.observe(el.parentElement!);
      return () => observer.disconnect();
    }
  }, [body, note, compact]);
  useLayoutEffect(() => {
    const el = input.current;
    if (!autoFocus || !el) return;
    const at = Math.min(initialCaret ?? el.value.length, el.value.length);
    // The field opens where the reader already is; focus never scrolls the page.
    el.focus({ preventScroll: true });
    el.setSelectionRange(at, at);
    setCaret(at);
    // Only the first focus places the caret; later renders keep the owner's selection.
  }, []);
  useLayoutEffect(() => {
    const next = placement.current;
    placement.current = null;
    if (next && input.current?.value === next.text)
      input.current.setSelectionRange(next.start, next.end, next.direction);
  }, [body]);
  useLayoutEffect(
    () => () => {
      uploadEpoch.current++;
    },
    [setBody, draftEpoch],
  );
  function writeText(
    text: string,
    start: number,
    end = start,
    direction: HTMLTextAreaElement["selectionDirection"] = "none",
  ) {
    if (input.current?.value === text)
      input.current.setSelectionRange(start, end, direction);
    else placement.current = { text, start, end, direction };
    setBody(text);
    setCaret(start);
  }
  function place(text: string, at: number) {
    input.current?.focus({ preventScroll: true });
    writeText(text, at);
  }
  /** Toolbar inserts act at the selection the field remembers, even after it lost focus. */
  function insert(text: (before: string, after: string) => string) {
    const el = input.current;
    if (!el) return;
    const value = el.value,
      start = el.selectionStart,
      end = el.selectionEnd;
    const added = text(value.slice(0, start), value.slice(end));
    place(
      value.slice(0, start) + added + value.slice(end),
      start + added.length,
    );
  }
  function choose(path: string) {
    const start = caret - (prefix?.length ?? 0) - 1;
    setDismissed(true);
    place(
      body.slice(0, start) + "#" + path + " " + body.slice(caret),
      start + path.length + 2,
    );
  }
  async function attach(image: File) {
    const field = input.current;
    if (!field || !upload) return;
    const epoch = uploadEpoch.current;
    const original = field.value;
    const originalStart = field.selectionStart;
    const originalEnd = field.selectionEnd;
    setUploadError(null);
    try {
      const { snippet } = await upload(image);
      if (epoch !== uploadEpoch.current) return;
      const { value, selectionStart, selectionEnd, selectionDirection } = field;
      // If the writer has moved on, attach at the end and leave their selection alone.
      const at =
        value === original &&
        selectionStart === originalStart &&
        selectionEnd === originalEnd
          ? selectionEnd
          : value.length;
      const before = value.slice(0, at);
      const after = value.slice(at);
      const lead = before && !before.endsWith("\n") ? "\n" : "";
      const tail = after && !after.startsWith("\n") ? "\n" : "";
      writeText(
        before + lead + snippet + tail + after,
        selectionStart,
        selectionEnd,
        selectionDirection,
      );
    } catch (error) {
      if (epoch === uploadEpoch.current)
        setUploadError(
          error instanceof Error
            ? error.message
            : t("editor.could_not_attach_the_image_try_again"),
        );
    }
  }
  const writingButton = writingScope && (
    <span className="writing-anchor" ref={setWritingAnchor} />
  );
  const toolbar = (
    <div className="composer-tools">
      {/* Tools act on the text without taking focus from it, so the caret and the phone keyboard stay. */}
      <div className="row" onMouseDown={(e) => e.preventDefault()}>
        {!compact && writingButton}
        <button
          className="button"
          aria-label={t("editor.add_label")}
          onClick={() => {
            setDismissed(false);
            setSelected(0);
            insert((before) => (/(^|\s)$/.test(before) ? "#" : " #"));
          }}
        >
          <Icon name="hash" />
        </button>
        <button
          className="button"
          aria-label={t("editor.add_checklist")}
          onClick={() =>
            insert((before) =>
              before.slice(before.lastIndexOf("\n") + 1).trim()
                ? "\n- [ ] "
                : "- [ ] ",
            )
          }
        >
          <Icon name="cbox" />
        </button>
        {upload && (
          <>
            <button
              className="button"
              aria-label={t("editor.attach_image")}
              onClick={() => file.current?.click()}
            >
              <Icon name="image" />
            </button>
            <input
              ref={file}
              hidden
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              onChange={(e) => {
                const value = e.target.files?.[0];
                if (value) void attach(value);
                e.currentTarget.value = "";
              }}
            />
          </>
        )}
      </div>
      <div className="row">
        {compact && writingButton}
        <span className="composer-hint">{formatShortcut("mod+enter")}</span>
        <button
          className="button primary"
          disabled={saving || saveDisabled || !body.trim()}
          onClick={onSave}
        >
          {saving
            ? t("app.saving")
            : note
              ? t("collaboration.done")
              : t("sharednotes.save")}
        </button>
      </div>
    </div>
  );
  return (
    <div
      className={
        note ? "note-editor" : "composer" + (compact ? " compact" : "")
      }
    >
      <div className="editor-wrap">
        <pre className="highlight" aria-hidden="true">
          {highlightedParts(body).map((p) => (
            <span key={p.index} className={p.kind}>
              {p.text}
            </span>
          ))}
          {"\n"}
        </pre>
        <textarea
          ref={input}
          rows={compact ? 1 : undefined}
          id={id}
          aria-label={note ? t("editor.edit_note") : t("app.new_note")}
          aria-autocomplete="list"
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open ? `${listId}-${active}` : undefined}
          value={body}
          placeholder={placeholder}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onChange={(e) => {
            const nextCaret = e.target.selectionStart;
            setBody(e.target.value);
            setCaret(nextCaret);
            setDismissed(false);
            setSelected(0);
          }}
          onKeyDown={(e) => {
            const mod = e.metaKey || e.ctrlKey;
            if (mod && e.key === "Enter") {
              e.preventDefault();
              if (!saveDisabled) onSave();
            } else if (mod && e.key.toLowerCase() === "s") {
              // In a note, ⌘S is useDraftEditor's save-in-place shortcut; editing continues.
              if (!note) {
                e.preventDefault();
                if (!saveDisabled) onSave();
              }
            } else if (open) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setSelected(
                  (active + (e.key === "ArrowDown" ? 1 : options.length - 1)) %
                    options.length,
                );
              } else if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                choose(options[active]!.path);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setDismissed(true);
              }
            } else if (e.key === "Escape") {
              e.currentTarget.blur();
            } else if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.altKey &&
              !e.nativeEvent.isComposing &&
              e.currentTarget.selectionStart === e.currentTarget.selectionEnd
            ) {
              const next = continueList(
                e.currentTarget.value,
                e.currentTarget.selectionStart,
              );
              if (next) {
                e.preventDefault();
                place(next.body, next.caret);
              }
            }
          }}
        />
      </div>
      {toolbar}
      {writingScope && writingAnchor && (
        <Suspense fallback={null}>
          <DraftWriting
            scope={writingScope}
            editor={input}
            body={body}
            enabled={!busy && !saveDisabled}
            onApply={(text, caret) => {
              setDismissed(true);
              setBody(text);
              setCaret(caret);
            }}
            anchor={writingAnchor}
          />
        </Suspense>
      )}
      {captureOptions}
      {(error || uploadError) && (
        <p className="error" role="alert">
          {error || uploadError}
        </p>
      )}
      {open && (
        <div
          className="autocomplete"
          role="listbox"
          id={listId}
          aria-label={t("app.labels")}
        >
          {options.map((option, index) => (
            <div
              key={option.path + option.fresh}
              id={`${listId}-${index}`}
              className={index === active ? "active" : ""}
              role="option"
              aria-selected={index === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(option.path)}
            >
              {option.fresh ? (
                <>
                  <span className="muted">{t("editor.new_label")}</span> #
                  {option.path}
                </>
              ) : (
                <>#{option.path}</>
              )}
            </div>
          ))}
        </div>
      )}
      {slash !== undefined && (
        <SlashCommands
          query={slash}
          onChoose={(choice) => {
            setDismissed(true);
            // The typed "/query" was only the way to the menu; it leaves with it.
            const start = body.lastIndexOf("\n", caret - 1) + 1;
            place(body.slice(0, start) + body.slice(caret), start);
            if (
              onRecordDecision &&
              choice.plugin === "decision-journal" &&
              choice.id === "record-decision"
            ) {
              onRecordDecision();
              return;
            }
            void api
              .command(choice.plugin, choice.id, choice.args ?? {})
              .then((value) =>
                window.dispatchEvent(
                  new CustomEvent("spunto:command-result", {
                    detail: {
                      value,
                      origin: {
                        plugin: choice.plugin,
                        command: choice.id,
                        args: choice.args,
                      },
                    },
                  }),
                ),
              )
              .catch((error) => setUploadError(error.message));
          }}
        />
      )}
    </div>
  );
}
