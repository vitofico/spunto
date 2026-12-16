import { useMemo, useState } from "react";
import { taskOffsets } from "../components/core/reading";
import styles from "../components/core/Reading.module.css";
import type { Note } from "../lib/types";
import { t } from "../lib/i18n";
import { searchExcerpt, searchMatchRanges } from "../lib/searchExcerpt";
import { highlight } from "./LibraryMatches";

const LIMIT = 4;

// Only remove lines with a server-rendered, valid checkbox. Never derive write
// positions from a truncated excerpt or from highlighted/normalized text.
function partition(note: Note) {
  const { body } = note;
  const prose: string[] = [];
  const tasks: { offset: number; text: string }[] = [];
  let start = 0;
  for (const [, index] of taskOffsets(note.html)) {
    const offset = Number(index);
    if (
      offset <= start ||
      body[offset - 1] !== "[" ||
      !/[ xX]/.test(body[offset] ?? "") ||
      body[offset + 1] !== "]"
    )
      continue;
    const line = body.lastIndexOf("\n", offset) + 1;
    const end = body.indexOf("\n", offset);
    prose.push(body.slice(start, line));
    tasks.push({
      offset,
      text: body.slice(offset + 2, end < 0 ? body.length : end).trim(),
    });
    start = end < 0 ? body.length : end + 1;
  }
  prose.push(body.slice(start));
  return { prose: prose.join(""), tasks };
}
export function SearchResultBody({
  note,
  words,
  body,
  onCheckbox,
}: {
  note: Note;
  words: string[];
  body: string;
  onCheckbox?: (offset: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { prose, tasks } = useMemo(() => partition(note), [note]);
  const excerpt = searchExcerpt(prose, words, 240, note.title);
  // Include the first matching task even if it is deep in a long list.
  const match =
    tasks.length > LIMIT
      ? tasks.find((task) => searchMatchRanges(task.text, words, true).length)
      : undefined;
  const shown = expanded
    ? tasks
    : tasks.filter((task, index) => index < LIMIT || task === match);
  return (
    <>
      {excerpt && (
        <p className="note-body search-excerpt">{highlight(excerpt, words)}</p>
      )}
      {tasks.length > 0 && (
        <div className={styles.tasks + " note-body"}>
          {shown.map(({ offset, text }) => (
            <label key={offset}>
              <input
                type="checkbox"
                checked={/[xX]/.test(body[offset] ?? "")}
                disabled={!onCheckbox}
                data-checkbox-offset={offset}
                onChange={() => onCheckbox?.(offset)}
              />
              <span>
                {text
                  ? highlight(searchExcerpt(text, words), words)
                  : t("tasks.untitled")}
              </span>
            </label>
          ))}
          {(expanded || shown.length < tasks.length) && (
            <button
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? t("notecard.show_less") : t("notecard.show_more")}
            </button>
          )}
        </div>
      )}
    </>
  );
}
