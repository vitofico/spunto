import { t, useLanguage } from "../../lib/i18n";
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
} from "react";
import { api, useLabels, useOwner, useWorkspaceRole } from "../../lib";
import { codeMask, labelTokens, labelKey, fold } from "../../lib/text";
import { formatShortcut } from "../../lib/platform";
import { Icon } from "./Icon";
import { useLabelPopup } from "./useLabelPopup";
import type { WritingScope } from "./WritingTray";

import { formatLines } from "./formatLines";
import type { EditorSnapshot } from "./draftWritingRanges";

type SlashMenu = typeof import("../../features/Slots").SlashCommands;
const loadSlots = () => import("../../features/Slots");
function SlashCommands(props: ComponentProps<SlashMenu>) {
  useLanguage();
  const [Menu, setMenu] = useState<SlashMenu | null>();
  useEffect(() => {
    if (Menu !== undefined) return;
    let active = true;
    void loadSlots().then(
      (module) => {
        if (active) setMenu(() => module.SlashCommands);
      },
      () => {
        if (active) setMenu(null);
      },
    );
    return () => {
      active = false;
    };
  }, [Menu]);
  if (Menu) return <Menu {...props} />;
  if (Menu === undefined) return <p role="status">{t("app.opening")}</p>;
  return (
    <p role="alert">
      {t("app.something_didn_t_load")}{" "}
      <button
        type="button"
        className="button"
        onClick={() => {
          props.owner?.editor.current?.focus();
          setMenu(undefined);
        }}
      >
        {t("app.try_again")}
      </button>
    </p>
  );
}

const ImageGeneration = lazy(() => import("../../features/ImageGeneration"));
const FormatPanel = lazy(() => import("./FormatPanel"));
const Templates = lazy(() => import("./Templates"));
const DraftWriting = lazy(() => import("./WritingTray"));
export function activeLabel(body: string, caret: number) {
  const match = /(?:^|[\s([])#([\p{L}\p{N}\p{M}_/-]*)$/u.exec(
    body.slice(0, caret),
  );
  if (!match || codeMask(body)[caret - match[1]!.length - 1]) return null;
  return match[1]!;
}
export function highlightedParts(body: string) {
  const parts: { text: string; index: number; kind: string }[] = [];
  function prose(value: string) {
    for (const text of value.split(/(`[^`\n]*`|^#{1,6}(?=\s)|\*\*|__)/gmu))
      if (text)
        parts.push({
          text,
          index: parts.length,
          kind: /^(?:`|#+$|\*\*|__)/.test(text) ? "markup" : "",
        });
  }
  let end = 0;
  for (const token of labelTokens(body)) {
    prose(body.slice(end, token.start));
    parts.push({
      text: body.slice(token.start, token.end),
      index: parts.length,
      kind: "label",
    });
    end = token.end;
  }
  prose(body.slice(end));
  return parts;
}
/** Enter inside a list: the next item, or the end of the list when the item is empty. */
export function continueList(body: string, caret: number) {
  const start = body.lastIndexOf("\n", caret - 1) + 1;
  const end = body.indexOf("\n", caret);
  const line = body.slice(start, end < 0 ? body.length : end);
  const item = /^(\s*)([-*+]|(\d+)([.)]))\s+(\[[ xX]\]\s+)?/.exec(line);
  // A caret inside the marker is not a list item yet: Enter splits the line as usual.
  if (!item || codeMask(body)[start] || caret < start + item[0].length)
    return null;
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
  // The text of a link may occur in its hidden destination or be a
  // refreshed note title. Consume an entire inline link as a single unit.
  const rendered = before.cloneContents();
  let at = 0;
  const walk = (node: Node): boolean => {
    if (
      node instanceof HTMLAnchorElement &&
      !node.classList.contains("label")
    ) {
      const start = body.indexOf("[", at);
      const end = start < 0 ? -1 : body.indexOf("](", start);
      if (end >= 0 && !body.slice(at, start).replace(/^[\s*_~#>+\d.-]+/, "")) {
        let depth = 1;
        at = end + 2;
        while (at < body.length && depth) {
          const ch = body[at++];
          if (ch === "\\") at++;
          else if (ch === "(") depth++;
          else if (ch === ")") depth--;
        }
        return !depth;
      }
    }
    if (node.nodeType === Node.TEXT_NODE) {
      for (const char of node.textContent ?? "") {
        const found = body.indexOf(char, at);
        if (found < 0) return false;
        at = found + char.length;
      }
    } else for (const child of node.childNodes) if (!walk(child)) return false;
    return true;
  };
  return walk(rendered) ? at : undefined;
}
interface Props {
  body: string;
  setBody: (body: string) => void;
  onSave: () => void;
  upload?: (file: File, signal?: AbortSignal) => Promise<{ snippet: string }>;
  placeholder?: string;
  autoFocus?: boolean;
  compact?: boolean;
  /** Where the caret starts when the editor opens focused; the end of the text by default. */
  caret?: number;
  note?: boolean;
  busy?: boolean;
  saveDisabled?: boolean;
  privateCapture?: boolean;
  captureOptions?: ReactNode;
  capturePrivacy?: ReactNode;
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
  privateCapture,
  captureOptions,
  capturePrivacy,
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
  const pendingUploads = useRef(new Map<number, AbortController>());
  const uploadSerial = useRef(0);
  const [uploads, setUploads] = useState<{ id: number; name: string }[]>([]);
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
  const options = useMemo(() => {
    const matches: { path: string; fresh: boolean }[] = [];
    if (prefix === null) return matches;
    const folded = fold(prefix);
    const key = labelKey(prefix);
    let fresh =
      !!prefix && labelTokens("#" + prefix)[0]?.end === prefix.length + 1;
    for (const { path } of labels.data?.labels ?? []) {
      if (!fold(path).startsWith(folded)) continue;
      if (fresh && labelKey(path) === key) fresh = false;
      if (matches.length < 6) matches.push({ path, fresh: false });
      // An exact match beyond the visible choices still rules out "New label".
      if (matches.length === 6 && !fresh) break;
    }
    if (fresh) matches.push({ path: prefix, fresh: true });
    return matches;
  }, [prefix, labels.data]);
  const open = prefix !== null && options.length > 0;
  const active = Math.min(selected, options.length - 1);
  useLabelPopup(input, listId, open, caret, active, body);
  const lineStart = body.lastIndexOf("\n", caret - 1) + 1;
  const slash =
    lineStart < caret && body[lineStart] === "/"
      ? body.slice(lineStart + 1, caret)
      : undefined;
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
  useLayoutEffect(() => {
    setUploads((items) => (items.length ? [] : items));
    return () => {
      uploadEpoch.current++;
      for (const controller of pendingUploads.current.values())
        controller.abort();
      pendingUploads.current.clear();
    };
  }, [setBody, draftEpoch]);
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
  async function insertAttachment(
    image: File,
    signal: AbortSignal,
    format?: (snippet: string) => string,
  ) {
    const field = input.current;
    if (!field || !upload) throw new DOMException("Aborted", "AbortError");
    const epoch = uploadEpoch.current;
    const original = field.value;
    const originalStart = field.selectionStart;
    const originalEnd = field.selectionEnd;
    const { snippet } = await upload(image, signal);
    if (
      epoch !== uploadEpoch.current ||
      signal.aborted ||
      input.current !== field
    )
      throw new DOMException("Aborted", "AbortError");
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
      before + lead + (format ? format(snippet) : snippet) + tail + after,
      selectionStart,
      selectionEnd,
      selectionDirection,
    );
  }
  async function attach(image: File) {
    if (!input.current || !upload) return;
    const epoch = uploadEpoch.current;
    const uploadId = ++uploadSerial.current;
    const controller = new AbortController();
    pendingUploads.current.set(uploadId, controller);
    setUploads((items) => [...items, { id: uploadId, name: image.name }]);
    setUploadError(null);
    try {
      await insertAttachment(image, controller.signal);
    } catch (error) {
      if (epoch === uploadEpoch.current && pendingUploads.current.has(uploadId))
        setUploadError(
          error instanceof Error
            ? error.message
            : t("editor.could_not_attach_the_image_try_again"),
        );
    } finally {
      pendingUploads.current.delete(uploadId);
      setUploads((items) => items.filter((item) => item.id !== uploadId));
    }
  }
  const writingButton = writingScope && (
    <span className="writing-anchor" ref={setWritingAnchor} />
  );
  const owner = useOwner();
  const role = useWorkspaceRole();
  const imageScope =
    upload &&
    writingScope &&
    owner &&
    role !== "viewer" &&
    !privateCapture &&
    !saveDisabled
      ? JSON.stringify([owner, writingScope.key])
      : null;
  const [imageOpen, setImageOpen] = useState<string | null>(null);
  useEffect(() => setImageOpen(null), [imageScope]);
  const [panel, setPanel] = useState<"templates" | "format">();
  const [end, setEnd] = useState(body.length);
  const [undo, setUndo] = useState<{ before: EditorSnapshot; after: string }>();
  useEffect(() => {
    setUndo(undefined);
    setPanel(undefined);
  }, [draftEpoch, owner, id]);
  useEffect(() => {
    if (undo && body !== undo.after) setUndo(undefined);
  }, [body, undo]);
  function togglePanel(next: "templates" | "format") {
    setDismissed(true);
    if (input.current) {
      setCaret(input.current.selectionStart);
      setEnd(input.current.selectionEnd);
    }
    setPanel(panel === next ? undefined : next);
  }
  function closePanel() {
    setPanel(undefined);
    input.current?.focus({ preventScroll: true });
  }
  function applyFormat(change: (s: EditorSnapshot) => EditorSnapshot) {
    const field = input.current;
    if (!field || field.value !== body) return;
    const before = {
      text: field.value,
      start: field.selectionStart,
      end: field.selectionEnd,
      direction: field.selectionDirection,
    };
    const next = change(before);
    if (before.text !== next.text) {
      setUndo({ before, after: next.text });
      setDismissed(true);
      writeText(next.text, next.start, next.end, next.direction);
    }
    closePanel();
  }
  const toolbar = (
    <div className="composer-tools">
      {/* Tools act on the text without taking focus from it, so the caret and the phone keyboard stay. */}
      <div className="row" onMouseDown={(e) => e.preventDefault()}>
        {!compact && writingButton}
        {capturePrivacy}
        <button
          className="button"
          aria-label={t("editor.add_label")}
          title={t("editor.add_label")}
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
          title={t("editor.add_checklist")}
          onClick={() =>
            input.current &&
            input.current.selectionStart !== input.current.selectionEnd
              ? applyFormat((s) => formatLines(s, "tasks"))
              : insert((before) =>
                  before.slice(before.lastIndexOf("\n") + 1).trim()
                    ? "\n- [ ] "
                    : "- [ ] ",
                )
          }
        >
          <Icon name="cbox" />
        </button>
        <button
          type="button"
          className="button"
          aria-expanded={panel === "format"}
          aria-label={t("fmt.format")}
          title={t("fmt.format")}
          onClick={() => {
            togglePanel("format");
          }}
        >
          <strong aria-hidden="true">Aa</strong>
        </button>
        <button
          type="button"
          className="button"
          title={t("template.title")}
          aria-label={t("template.title")}
          aria-expanded={panel === "templates"}
          onClick={() => {
            togglePanel("templates");
          }}
        >
          <svg
            aria-hidden="true"
            className="icon command-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
            strokeLinecap="round"
          >
            <rect x="7" y="6" width="13" height="15" rx="2" />
            <path d="M3 16V4a2 2 0 0 1 2-2h10" />
          </svg>
          <span>{t("template.title")}</span>
        </button>
        {imageScope && (
          <button
            className="button"
            type="button"
            aria-haspopup="dialog"
            aria-label={t("images.title")}
            title={t("images.title")}
            disabled={uploads.length > 0}
            onClick={() => {
              setDismissed(true);
              setImageOpen(imageScope);
            }}
          >
            <svg
              aria-hidden="true"
              className="icon command-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinejoin="round"
              strokeLinecap="round"
            >
              <path d="M12 4H5A2 2 0 0 0 3 6V19A2 2 0 0 0 5 21H18A2 2 0 0 0 20 19V12M3 17L8 12L13 17M12 16L15 13L20 18" />
              <path
                fill="currentColor"
                stroke="none"
                d="M18 0L19.6 4.4L24 6L19.6 7.6L18 12L16.4 7.6L12 6L16.4 4.4Z"
              />
            </svg>
            <span>{t("images.title")}</span>
          </button>
        )}
        {upload && (
          <>
            <button
              className="button"
              aria-label={t("editor.attach_image")}
              title={t("editor.attach_image")}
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
          disabled={
            saving || saveDisabled || uploads.length > 0 || !body.trim()
          }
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
          // Fetch the slash menu before "/" can be typed, so its keys work at once.
          onFocus={() => void loadSlots().catch(() => {})}
          rows={compact ? 1 : undefined}
          id={id}
          aria-label={note ? t("editor.edit_note") : t("app.new_note")}
          aria-autocomplete="list"
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open ? `${listId}-${active}` : undefined}
          value={body}
          placeholder={placeholder}
          onSelect={(e) => {
            setCaret(e.currentTarget.selectionStart);
            setEnd(e.currentTarget.selectionEnd);
          }}
          onChange={(e) => {
            const nextCaret = e.target.selectionStart;
            setBody(e.target.value);
            setCaret(nextCaret);
            setDismissed(false);
            setSelected(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape" && panel && !open) {
              e.preventDefault();
              e.stopPropagation();
              closePanel();
              return;
            }
            if (e.key === "Tab" && e.shiftKey) {
              setDismissed(true);
              return;
            }
            const mod = e.metaKey || e.ctrlKey;
            if (mod && e.key === "Enter") {
              e.preventDefault();
              if (!saveDisabled && pendingUploads.current.size === 0) onSave();
            } else if (mod && e.key.toLowerCase() === "s") {
              // In a note, ⌘S is useDraftEditor's save-in-place shortcut; editing continues.
              if (!note) {
                e.preventDefault();
                if (!saveDisabled && pendingUploads.current.size === 0)
                  onSave();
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
      {imageScope && imageOpen === imageScope && (
        <Suspense fallback={<p role="status">{t("app.opening")}</p>}>
          <ImageGeneration
            opener={input.current}
            onClose={() => setImageOpen(null)}
            insert={insertAttachment}
          />
        </Suspense>
      )}
      {undo && body === undo.after && (
        <section className="row">
          <button
            className="button"
            type="button"
            onClick={() => {
              if (input.current?.value !== undo.after) return;
              closePanel();
              writeText(
                undo.before.text,
                undo.before.start,
                undo.before.end,
                undo.before.direction,
              );
              setUndo(undefined);
            }}
          >
            {t("fmt.format")} · {t("settingsplugins.undo")}
          </button>
        </section>
      )}
      {panel === "format" && (
        <Suspense fallback={null}>
          <FormatPanel
            snapshot={{ text: body, start: caret, end, direction: "none" }}
            apply={applyFormat}
            close={closePanel}
          />
        </Suspense>
      )}
      {panel === "templates" && (
        <Suspense fallback={null}>
          <Templates
            body={body}
            editor={input}
            write={writeText}
            epoch={draftEpoch}
            selection={body.slice(caret, end)}
            close={closePanel}
          />
        </Suspense>
      )}
      {uploads.length > 0 && (
        <ul aria-label={t("capture.uploads")}>
          {uploads.map((item) => (
            <li key={item.id}>
              <span role="status">
                {t("capture.uploading", { name: item.name })}
              </span>{" "}
              <button
                className="button"
                onClick={() => {
                  const controller = pendingUploads.current.get(item.id);
                  pendingUploads.current.delete(item.id);
                  controller?.abort();
                  setUploads((items) =>
                    items.filter((value) => value.id !== item.id),
                  );
                }}
              >
                {t("capture.cancel_upload", { name: item.name })}
              </button>
            </li>
          ))}
        </ul>
      )}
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
      {privateCapture && (
        <p className="muted" role="status">
          {t("capture.privateHint")}
        </p>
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
      {!dismissed && !open && slash !== undefined && (
        <SlashCommands
          owner={{ editor: input, dismiss: () => setDismissed(true) }}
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
