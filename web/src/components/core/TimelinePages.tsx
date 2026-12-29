import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { t, useLanguage } from "../../lib/i18n";
import type { Note } from "../../lib/types";
import {
  ExpandedPreviews,
  groupedNotes,
  notesByDay,
  NoteCard,
} from "./NoteCard";

const TaskRows = lazy(() => import("../../features/TaskRows"));
const size = 50;
interface Position {
  center: number;
  manual: boolean;
  heights: number[];
  expanded: Set<string>;
}
// Keep the measurements only as long as the original query data is cached.
// Back from a note restores the right spacers before the shell scrolls.
const positions = new WeakMap<Note, Position>();

export function mountedPages(count: number, current: number, focused?: number) {
  const start = Math.max(0, Math.min(current - 2, count - 5));
  const result = new Set(
    Array.from({ length: Math.min(count, 5) }, (_, i) => start + i),
  );
  if (
    focused !== undefined &&
    !result.has(focused) &&
    focused >= 0 &&
    focused < count
  ) {
    result.delete(current - start < 2 ? start + 4 : start);
    result.add(focused);
  }
  return result;
}

function Page({
  index,
  items,
  position,
  continued,
  tasks,
}: {
  tasks?: boolean;
  index: number;
  items: Note[];
  position: Position;
  continued: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const language = useLanguage();
  const day = new Date().toDateString();
  const groups = useMemo(
    () => (tasks ? [] : groupedNotes(items)),
    [items, language, day, tasks],
  );
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => {
      if (el.offsetHeight) position.heights[index] = el.offsetHeight;
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [index, position, items]);
  return (
    <div ref={ref} className="timeline-page" data-timeline-page={index}>
      {tasks ? (
        <Suspense fallback={<p role="status">{t("app.opening")}</p>}>
          <TaskRows notes={items} />
        </Suspense>
      ) : (
        groups.map((group, n) => (
          <section key={group.title} aria-label={group.title}>
            <h2 className={continued && !n ? "sr-only" : "overline day"}>
              {group.title}
            </h2>
            <div className="note-pane">
              {group.notes.map((note) => (
                <NoteCard key={note.id} note={note} />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

export function TimelinePages({
  notes,
  hasNext,
  loading,
  failed,
  fetchNext,
  tasks,
}: {
  tasks?: boolean;
  notes: Note[];
  hasNext: boolean;
  loading: boolean;
  /** The last request for more failed: the next one waits for the reader. */
  failed: boolean;
  fetchNext: () => Promise<unknown>;
}) {
  useLanguage();
  const [position] = useState<Position>(
    () =>
      positions.get(notes[0]) ?? {
        center: 0,
        manual: false,
        heights: [],
        expanded: new Set(),
      },
  );
  const [manual, setManual] = useState(position.manual);
  const [current, setCurrent] = useState(position.center);
  const [focused, setFocused] = useState<number>();
  const root = useRef<HTMLElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<string | null>(null);
  const pages = useMemo(() => {
    const grouped = tasks ? notes : notesByDay(notes).flat();
    return Array.from(
      { length: Math.ceil(grouped.length / size) },
      (_, index) => grouped.slice(index * size, (index + 1) * size),
    );
  }, [notes, tasks]);
  const center = Math.max(0, Math.min(current, pages.length - 1));
  const visible = manual
    ? new Set([center])
    : mountedPages(pages.length, center, focused);
  useLayoutEffect(() => {
    if (notes.length) positions.set(notes[0], position);
    position.center = center;
    position.manual = manual;
    if (focusAfter.current) {
      const target = Array.from(
        root.current!.querySelectorAll<HTMLElement>("[data-note-id]"),
      )
        .find((el) => el.dataset.noteId === focusAfter.current)
        ?.querySelector<HTMLElement>("a.time");
      if (target) {
        focusAfter.current = null;
        target.focus();
        target.scrollIntoView?.({ block: "nearest" });
      }
    }
  });
  useEffect(() => {
    if (manual || pages.length <= 5) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const top = innerHeight / 2;
        const rows = root.current?.querySelectorAll<HTMLElement>(
          "[data-timeline-page]",
        );
        if (!rows) return;
        const page = Array.from(rows).findIndex(
          (el) => el.getBoundingClientRect().bottom >= top,
        );
        setCurrent(page < 0 ? pages.length - 1 : page);
      });
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [manual, pages.length]);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || manual || !hasNext || failed) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !loading) void fetchNext();
      },
      { rootMargin: "400px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [manual, hasNext, loading, failed, fetchNext]);
  const move = (index: number) => {
    if (!pages[index]) return;
    focusAfter.current = pages[index][0].id;
    setCurrent(index);
  };
  return (
    <>
      {(pages.length > 1 || hasNext) && (
        <label className="timeline-paging">
          <input
            type="checkbox"
            checked={manual}
            onChange={(event) => {
              const enabled = event.target.checked;
              setManual(enabled);
              setFocused(undefined);
              setCurrent(0);
            }}
          />
          {t("timeline.manual")}
        </label>
      )}
      <section
        ref={root}
        aria-label={t("review.notes")}
        onFocus={(event) => {
          const page = event.target.closest<HTMLElement>(
            "[data-timeline-page]",
          );
          setFocused(page ? Number(page.dataset.timelinePage) : undefined);
        }}
        onBlur={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            setFocused(undefined);
        }}
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            event.altKey ||
            event.metaKey ||
            event.ctrlKey ||
            !["j", "k"].includes(event.key)
          )
            return;
          const target = event.target as HTMLElement;
          if (
            target.closest(
              "input,textarea,select,[contenteditable=true],[role=dialog]",
            )
          )
            return;
          const id =
            target.closest<HTMLElement>("[data-note-id]")?.dataset.noteId;
          if (!id) return;
          const step = event.key === "j" ? 1 : -1;
          const index = Number(
            target.closest<HTMLElement>("[data-timeline-page]")?.dataset
              .timelinePage,
          );
          const row = pages[index]?.findIndex((note) => note.id === id);
          if (
            row === undefined ||
            pages[index][row + step] ||
            visible.has(index + step) ||
            !pages[index + step]
          )
            return;
          event.preventDefault();
          const adjacent = pages[index + step];
          focusAfter.current = adjacent[step > 0 ? 0 : adjacent.length - 1].id;
          setCurrent(index + step);
        }}
      >
        <ExpandedPreviews.Provider value={position.expanded}>
          {pages.map((items, index) => {
            if (!visible.has(index))
              return manual ? null : (
                <div
                  key={index}
                  data-timeline-page={index}
                  aria-hidden="true"
                  style={{
                    height: position.heights[index] ?? items.length * 150,
                  }}
                />
              );
            const last = pages[index - 1]?.at(-1);
            const continued =
              !!last &&
              !manual &&
              last.pinned === items[0].pinned &&
              (last.pinned ||
                new Date(last.created_at).toDateString() ===
                  new Date(items[0].created_at).toDateString());
            return (
              <Page
                tasks={tasks}
                key={index}
                index={index}
                items={items}
                continued={continued}
                position={position}
              />
            );
          })}
        </ExpandedPreviews.Provider>
      </section>
      {manual && (
        <nav className="timeline-paging" aria-label={t("review.notes")}>
          <button
            className="button"
            disabled={center <= 0}
            onClick={() => move(center - 1)}
          >
            {t("timeline.previous")}
          </button>
          <span role="status">
            {t("timeline.page", { number: center + 1 })}
          </span>
          <button
            className="button"
            disabled={!pages[center + 1]}
            onClick={() => move(center + 1)}
          >
            {t("timeline.next")}
          </button>
        </nav>
      )}
      {!tasks && notes.length >= 12 && (!manual || center > 0) && (
        <button
          className="button"
          onClick={() => {
            const top = root.current;
            if (!top) return;
            top.tabIndex = -1;
            top.focus({ preventScroll: true });
            setCurrent(0);
            top.scrollIntoView?.({ block: "start" });
          }}
        >
          {t("reading.top")}
        </button>
      )}
      <div ref={sentinel} />
      {hasNext && (!manual || center === pages.length - 1) && (
        <button
          className="button load-more"
          disabled={loading}
          onClick={() => void fetchNext()}
        >
          {loading
            ? t("timeline.loading_more_notes")
            : t("timeline.load_more_notes")}
        </button>
      )}
    </>
  );
}
