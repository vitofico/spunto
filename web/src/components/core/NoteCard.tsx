import { duration, wordCount, taskSummary } from "./reading";
import styles from "./Reading.module.css";
import { getLanguage, t, useLanguage } from "../../lib/i18n";
import DOMPurify from "dompurify";
import {
  createContext,
  useContext,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useLocation } from "wouter";
import { noteLinkIds } from "../../lib/text";
import {
  api,
  invalidateContent,
  invalidateContentSoon,
  safeError,
  useManifest,
  useWorkspaceRole,
  type Note,
} from "../../lib";
import { EntryMeta } from "../../features/TimelineSlots";
import { Icon } from "./Icon";
import { MoreMenu } from "./Menu";
import { useToast } from "./Toast";
const SuggestionLine = lazy(() => import("../../features/SuggestionLine"));

export function toggleRenderedCheckbox(body: string, offset: number) {
  if (
    !Number.isInteger(offset) ||
    offset < 1 ||
    body[offset - 1] !== "[" ||
    body[offset + 1] !== "]" ||
    !/[ xX]/.test(body[offset] ?? "")
  )
    return body;
  return (
    body.slice(0, offset) +
    (body[offset] === " " ? "x" : " ") +
    body.slice(offset + 1)
  );
}
/** A failed write says what happened; offline it never suggests a draft was involved. */
export function failure(error: unknown) {
  const safe = safeError(error);
  return safe.status === 0
    ? t("notecard.can_t_reach_the_server_nothing_changed_try")
    : safe.message;
}
export type NoteLinks = Record<string, { name: string; excerpt: string }>;
/**
 * Rendered Markdown. `body` (default: the note's own) decides which task boxes show ticked, so a
 * tick appears before the server answers; a toggle never shifts the offsets the server rendered.
 */
export const ExpandedPreviews = createContext<Set<string> | null>(null);
export function NoteBody({
  note,
  body,
  onCheckbox,
  clamp = false,
  preview = false,
  renderTitle,
  links,
}: {
  note: Note;
  body?: string;
  onCheckbox?: (offset: number) => void;
  clamp?: boolean;
  preview?: boolean;
  renderTitle?: (title: string | null) => ReactNode;
  /** What each linked note is called now; without it a link keeps the caption it was saved with. */
  links?: NoteLinks;
}) {
  useLanguage();
  const content = useRef<HTMLDivElement>(null);
  const remembered = useContext(ExpandedPreviews);
  const [expanded, setOpen] = useState(() => remembered?.has(note.id) ?? false);
  function setExpanded(open: boolean) {
    if (open) remembered?.add(note.id);
    else remembered?.delete(note.id);
    setOpen(open);
  }
  const [overflows, setOverflows] = useState(false);
  const ticks = body ?? note.body;
  const linked = useMemo(() => noteLinkIds(note.html), [note.html]);
  const names = JSON.stringify(links ?? {});
  const { html, title } = useMemo(() => {
    const safe = note.html
      ? // Markdown hard breaks include a following layout newline. Remove only
        // that redundant newline before preserving ordinary paragraph breaks.
        DOMPurify.sanitize(note.html.replace(/<br>\n/g, "<br>"), {
          ADD_ATTR: ["data-checkbox-index", "data-checkbox-offset"],
        })
      : "";
    if (!safe || (!preview && !linked.length))
      return { html: safe, title: null };
    const content = document.createElement("div");
    content.innerHTML = safe;
    const summaries: NoteLinks = JSON.parse(names);
    for (const link of content.querySelectorAll('a[href^="/n/"]')) {
      const id = link.getAttribute("href")!.slice(3).toLowerCase();
      if (!linked.includes(id)) continue;
      link.classList.add("note-link");
      const summary = summaries[id];
      if (!summary) continue;
      link.textContent = summary.name || t("vocabulary.untitled_note");
      if (summary.excerpt) link.setAttribute("title", summary.excerpt);
    }
    if (!preview) return { html: content.innerHTML, title: null };
    const first = content.firstElementChild;
    const complete =
      first?.matches("h1,h2,h3,h4,h5,h6,p") &&
      first.textContent?.trim() === note.title.trim();
    // Only the server's canonical label anchors move to chips; code and ordinary links stay intact.
    if (note.labels?.length) {
      for (const label of content.querySelectorAll('a.label[href^="/l/"]')) {
        const paragraph = label.closest("p");
        const wrapper = paragraph?.textContent
          ?.split(label.textContent ?? "")
          .map((part) => part.trim())
          .join("|");
        label.remove();
        if (
          paragraph &&
          (!paragraph.textContent?.trim() ||
            /^(?:\(\|\)|\[\|\]|\{\|\})$/.test(wrapper ?? "")) &&
          !paragraph.querySelector("a,input,img,code")
        )
          paragraph.remove();
      }
    }
    const title =
      complete &&
      first!.parentElement === content &&
      !first!.querySelector("a,input,button,img,code,pre")
        ? first!.textContent?.trim() || null
        : null;
    if (title) first!.remove();
    return { html: content.innerHTML, title };
  }, [note.html, note.title, note.labels, preview, linked, names]);
  useLayoutEffect(() => {
    let number = 0;
    for (const box of content.current?.querySelectorAll<HTMLInputElement>(
      "input[data-checkbox-offset]",
    ) ?? []) {
      box.checked = /[xX]/.test(
        ticks[Number(box.dataset.checkboxOffset)] ?? "",
      );
      box.disabled = !onCheckbox;
      number++;
      box.closest("li")?.classList.add("task-row");
      const task = box.closest("li")?.cloneNode(true) as
        HTMLElement | undefined;
      task?.querySelectorAll("ul,ol").forEach((list) => list.remove());
      box.setAttribute(
        "aria-label",
        task?.textContent?.trim() || t("notecard.task", { number }),
      );
    }
  });
  useLayoutEffect(() => {
    const el = content.current;
    const frame = el?.parentElement;
    if (!clamp || !el || !frame) return;
    const check = () =>
      setOverflows(
        expanded ||
          el.offsetHeight > frame.clientHeight + 1 ||
          [...el.querySelectorAll(":scope > p")].some(
            (p) => p.scrollHeight > p.clientHeight + 1,
          ),
      );

    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [clamp, expanded, note.html, note.body]);
  const className = "note-body" + (note.machine ? " machine" : "");
  const text = !note.html ? (
    <div ref={content} className={className} style={{ whiteSpace: "pre-wrap" }}>
      {note.body}
    </div>
  ) : (
    <div
      ref={content}
      className={className}
      onClick={(e) => {
        const target = e.target as HTMLElement;
        // On a phone the whole task row is the target, not only the box.
        const box =
          target.closest<HTMLInputElement>("input[type=checkbox]") ??
          (window.matchMedia?.("(max-width: 599px)").matches &&
          !target.closest("a")
            ? target
                .closest("li")
                ?.querySelector<HTMLInputElement>(
                  ":scope > input[type=checkbox], :scope > p > input[type=checkbox]",
                )
            : null);
        if (!box) return;
        // The box keeps its native toggle: it already shows the new state, which the next render confirms.
        e.stopPropagation();
        const offset = Number(box.dataset.checkboxOffset);
        if (
          onCheckbox &&
          box.dataset.checkboxOffset !== undefined &&
          Number.isInteger(offset)
        )
          onCheckbox(offset);
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
  if (!clamp)
    return (
      <>
        {renderTitle?.(title)}
        {text}
      </>
    );
  return (
    <>
      {renderTitle?.(title)}
      <div
        className="clamp"
        onFocus={(event) => {
          if (!expanded && overflows) {
            const target = event.target;
            setExpanded(true);
            requestAnimationFrame(() =>
              target.scrollIntoView?.({ block: "nearest" }),
            );
          }
        }}
        data-clamped={!expanded || undefined}
        data-overflow={(overflows && !expanded) || undefined}
      >
        {text}
      </div>
      {overflows && (
        <button
          className="show-more"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t("notecard.show_less") : t("notecard.show_more")}
        </button>
      )}
    </>
  );
}
function PluginProvenance({ note }: { note: Note }) {
  const manifest = useManifest();
  const ref = note.source.ref;
  const plugin = manifest.data?.plugins.find((p) => p.id === ref);
  return (
    <span className="chip">
      <span aria-hidden="true">✧ </span>
      {t("notecard.via")} {plugin?.name ?? ref ?? t("notecard.a_plugin")}
    </span>
  );
}
/** Whose words these are: "via Claude Code" for agents, "✧ via Weekly digest" for plugin-written notes. */
export function Provenance({ note }: { note: Note }) {
  useLanguage();
  if (note.machine) return <PluginProvenance note={note} />;
  if (note.origin === "owner" && note.updated_via_agent)
    return <span className="chip">{t("notecard.edited_by_agent")}</span>;
  if (note.origin !== "agent") return null;
  return (
    <span className="chip">
      <span className="agent-glyph" aria-hidden="true">
        &gt;_
      </span>{" "}
      {t("notecard.via_2")}
      {note.source.ref ?? t("notecard.an_agent")}
    </span>
  );
}
type FlagName = "pinned" | "archived" | "trashed";
const flagDone: () => Record<FlagName, [on: string, off: string]> = () => ({
  pinned: [t("notecard.pinned"), t("notecard.unpinned")],
  archived: [t("slots.archived"), t("notecard.unarchived")],
  trashed: [t("notecard.moved_to_trash"), t("notecard.restored")],
});
/** Pin, archive and trash with an Undo toast; resolves true once the change is saved and shown. */
export function useNoteFlag() {
  const toast = useToast();
  return useCallback(
    async (
      note: Note,
      flag: FlagName,
      value: boolean,
      afterUndo?: () => void,
    ) => {
      try {
        await api.flags(note.id, { [flag]: value });
      } catch (error) {
        toast.show({ message: failure(error) });
        return false;
      }
      toast.show({
        message: flagDone()[flag][value ? 0 : 1],
        actionLabel: t("settingsplugins.undo"),
        onAction: () =>
          void api
            .flags(note.id, { [flag]: !value })
            .then(invalidateContent)
            .then(afterUndo, (error) =>
              toast.show({ message: failure(error) }),
            ),
      });
      await invalidateContent();
      return true;
    },
    [toast],
  );
}
/** Moves focus to a card's link once it is on screen (after a pin or an undo moved it). */
export function focusEntry(id: string) {
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLElement>(
        `article.entry[data-note-id="${CSS.escape(id)}"] a.time`,
      )
      ?.focus(),
  );
}
function neighbour(article: HTMLElement | null) {
  const all = [
    ...document.querySelectorAll<HTMLElement>("article.entry[data-note-id]"),
  ];
  const at = article ? all.indexOf(article) : -1;
  return at < 0 ? undefined : (all[at + 1] ?? all[at - 1])?.dataset.noteId;
}
const tickQueues = new Map<
  string,
  { body: string; version: number; saving: boolean; tail: Promise<void> }
>();
/**
 * Ticks on one note go out one at a time, each on the text the server last returned, so quick taps never race.
 * That text is kept until the refetched note is here: a tap before then would start from the earlier one.
 */
export function queueTick(
  note: Pick<Note, "id" | "body" | "version">,
  offset: number,
) {
  let queue = tickQueues.get(note.id);
  if (!queue || (!queue.saving && note.version > queue.version))
    tickQueues.set(
      note.id,
      (queue = {
        body: note.body,
        version: note.version,
        saving: true,
        tail: Promise.resolve(),
      }),
    );
  const q = queue;
  q.saving = true;
  const run = q.tail.then(async () => {
    const saved = await api.updateNote(
      note.id,
      toggleRenderedCheckbox(q.body, offset),
      q.version,
    );
    q.body = saved.body;
    q.version = saved.version;
  });
  const tail = run.catch(() => {});
  q.tail = tail;
  return run.finally(() => {
    if (q.tail !== tail) return;
    q.saving = false;
    void invalidateContentSoon().finally(() => {
      if (q.tail === tail && tickQueues.get(note.id) === q)
        tickQueues.delete(note.id);
    });
  });
}
export const NoteCard = memo(function NoteCard({
  note,
  searchPreview,
}: {
  note: Note;
  searchPreview?: {
    title: ReactNode;
    render: (body: string, onCheckbox?: (offset: number) => void) => ReactNode;
    meaning: boolean;
  };
}) {
  const locale = useLanguage();
  const canEdit = useWorkspaceRole() !== "viewer";
  const [, navigate] = useLocation();
  const toast = useToast();
  const flag = useNoteFlag();
  const article = useRef<HTMLElement>(null);
  const [allLabels, setAllLabels] = useState(false);
  const [ticked, setTicked] = useState<string>();
  // A capture the server has not acknowledged yet (see useDraftEditor).
  const queued = note.id.startsWith("queued:");
  const name = note.title || t("vocabulary.untitled_note");
  useEffect(() => {
    if (!tickQueues.get(note.id)?.saving) setTicked(undefined);
  }, [note.id, note.version]);
  const leave = async (change: "archived" | "trashed", value: boolean) => {
    const next = neighbour(article.current);
    if ((await flag(note, change, value, () => focusEntry(note.id))) && next)
      focusEntry(next);
  };
  const edit = () => navigate("/n/" + note.id, { state: { edit: true } });
  const actions: Record<string, () => void> = {
    edit,
    label: edit,
    pin: () =>
      void flag(note, "pinned", !note.pinned, () => focusEntry(note.id)).then(
        (done) => done && focusEntry(note.id),
      ),
    archive: () => void leave("archived", !note.archived),
    trash: () => void leave("trashed", !note.trashed),
  };
  const latest = useRef(actions);
  latest.current = actions;
  useEffect(() => {
    const el = article.current;
    if (!el || queued || !canEdit) return;
    // The timeline's single-key shortcuts (App) ask the focused card to act like its own controls.
    const act = (event: Event) =>
      latest.current[String((event as CustomEvent).detail)]?.();
    el.addEventListener("spunto:entry-action", act);
    return () => el.removeEventListener("spunto:entry-action", act);
  }, [queued, canEdit]);
  const tick = (offset: number) => {
    setTicked((current) =>
      toggleRenderedCheckbox(current ?? note.body, offset),
    );
    queueTick(note, offset).catch((error) => {
      setTicked(undefined);
      toast.show({ message: failure(error) });
    });
  };
  const words = useMemo(
    () => (note.body.length >= 400 ? wordCount(note.body) : 0),
    [note.body],
  );
  const progress = useMemo(
    () => taskSummary(note.html, ticked ?? note.body),
    [note.html, ticked, note.body, locale],
  );
  const labels = note.labels ?? [];
  const created = new Date(note.created_at);
  const time = created.toLocaleTimeString(getLanguage(), {
    ...(note.pinned || searchPreview
      ? ({
          day: "numeric",
          month: "short",
          year:
            created.getFullYear() === new Date().getFullYear()
              ? undefined
              : "numeric",
        } as const)
      : {}),
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <article
      ref={article}
      className={"entry " + styles.card + (queued ? " queued" : "")}
      data-machine={note.machine || undefined}
      data-note-id={queued ? undefined : note.id}
      aria-busy={queued || undefined}
    >
      <div
        className="entry-main"
        onClick={(e) => {
          if (
            queued ||
            (e.target as HTMLElement).closest("a,input,button,summary,label") ||
            window.getSelection()?.isCollapsed === false
          )
            return;
          navigate("/n/" + note.id);
        }}
      >
        {searchPreview ? (
          <div>
            <h3 className="entry-title">
              <Link href={"/n/" + note.id}>{searchPreview.title || name}</Link>
            </h3>
            {searchPreview.render(
              ticked ?? note.body,
              canEdit && !queued && !note.trashed ? tick : undefined,
            )}
          </div>
        ) : (
          <NoteBody
            preview
            renderTitle={(title) => {
              const link = queued ? (
                title
              ) : (
                <Link
                  href={"/n/" + note.id}
                  className="time"
                  aria-label={`${note.pinned ? t("notecard.pinned") + ", " : ""}${time}, ${title ?? name}`}
                >
                  {title ?? time}
                </Link>
              );
              return title ? <h3 className="entry-title">{link}</h3> : link;
            }}
            note={note}
            body={ticked}
            clamp
            onCheckbox={canEdit && !queued && !note.trashed ? tick : undefined}
          />
        )}
      </div>
      <div className="entry-meta">
        {searchPreview?.meaning && (
          <span className="search-meaning">{t("search.similar_meaning")}</span>
        )}
        <time className={styles.meta} dateTime={note.created_at}>
          {time}
        </time>
        {progress && <span className={styles.meta}>{progress}</span>}
        {words > 200 && <span className={styles.meta}>{duration(words)}</span>}
        {note.archived && <span className="chip">{t("slots.archived")}</span>}
        {note.trashed && <span className="chip">{t("note.in_trash")}</span>}
        {note.trashed && canEdit && !queued && (
          <button className="button" onClick={actions.trash}>
            {t("note.restore")}
          </button>
        )}
        {(allLabels ? labels : labels.slice(0, 4)).map((label) => (
          <Link
            key={label}
            className="label-pill"
            title={t("reading.label") + " · " + label}
            aria-description={t("reading.label")}
            href={"/l/" + encodeURIComponent(label)}
          >
            {label}
          </Link>
        ))}
        {labels.length > 4 && (
          <button
            className="show-more"
            aria-expanded={allLabels}
            onClick={() => setAllLabels(!allLabels)}
          >
            {allLabels
              ? t("notecard.show_less")
              : t("reading.more") + " +" + (labels.length - 4)}
          </button>
        )}
        {note.private && (
          <span className="chip">
            <Icon name="lock" /> {t("note.private")}
          </span>
        )}
        <Provenance note={note} />
        {note.conflict_of && (
          <span className="conflict">
            {t("notecard.conflicted_copy")}
            <Link href={"/n/" + note.id}>{t("review.compare")}</Link>
          </span>
        )}
        {note.annotations?.some((a) => a.kind === "meta") && (
          <EntryMeta note={note} />
        )}
        {queued && (
          <span className="waiting">{t("notecard.waiting_to_sync")}</span>
        )}
      </div>
      {canEdit &&
        !queued &&
        note.suggestions?.some(
          (item) =>
            item.status === "pending" ||
            (item.receipt?.undoable && item.action !== "add_label"),
        ) && (
          <Suspense fallback={null}>
            <SuggestionLine note={note} />
          </Suspense>
        )}
      {canEdit && !queued && (
        <MoreMenu
          label={t("notecard.actions_for_value1", { value1: name })}
          items={
            note.trashed
              ? [{ label: t("note.restore"), onSelect: actions.trash! }]
              : [
                  { label: t("notecard.edit"), onSelect: edit },
                  {
                    label: note.pinned ? t("note.unpin") : t("slots.pin"),
                    onSelect: actions.pin!,
                  },
                  {
                    label: note.archived
                      ? t("note.unarchive")
                      : t("app.archive"),
                    onSelect: actions.archive!,
                  },
                  { label: t("app.move_to_trash"), onSelect: actions.trash! },
                ]
          }
        />
      )}
    </article>
  );
});
export function dayLabel(value: string) {
  const date = new Date(value),
    today = new Date();
  const start = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(today) - start(date)) / 86400000);
  return days === 0
    ? t("notecard.today")
    : days === 1
      ? t("notecard.yesterday")
      : date.toLocaleDateString(getLanguage(), {
          weekday: "long",
          month: "long",
          day: "numeric",
          year:
            date.getFullYear() !== today.getFullYear() ? "numeric" : undefined,
        });
}
export function notesByDay(notes: Note[]) {
  const groups = new Map<string, Note[]>();
  for (const note of notes) {
    const day = note.pinned
      ? "pinned"
      : new Date(note.created_at).toDateString();
    const existing = groups.get(day);
    if (existing) existing.push(note);
    else groups.set(day, [note]);
  }
  return [...groups.values()];
}
export function groupedNotes(notes: Note[]) {
  return notesByDay(notes).map((group) => ({
    title: group[0].pinned
      ? t("notecard.pinned")
      : dayLabel(group[0].created_at),
    notes: group,
  }));
}
