import type { EditorSnapshot } from "./draftWritingRanges";
import { formatLines, type Block } from "./formatLines";
import { t } from "../../lib/i18n";
import styles from "./DraftWriting.module.css";

type Format = Block | "bold" | "italic" | "code" | "fence" | "date" | "time";
const commands: Format[][] = [
  ["bold", "italic", "code", "fence"],
  ["heading", "subheading", "quote", "plain"],
  ["bullets", "numbers", "tasks", "toggle"],
  ["date", "time"],
];

export function formatEdit(
  snapshot: EditorSnapshot,
  command: Format,
  now = new Date(),
): EditorSnapshot {
  const { text, start, end } = snapshot;
  const selected = text.slice(start, end);
  if (command === "date" || command === "time") {
    const two = (n: number) => String(n).padStart(2, "0");
    const value =
      command === "date"
        ? [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join(
            "-",
          )
        : [now.getHours(), now.getMinutes()].map(two).join(":");
    // Inserting a timestamp never consumes a selection.
    return {
      ...snapshot,
      text: text.slice(0, end) + value + text.slice(end),
      start: end + value.length,
      end: end + value.length,
    };
  }
  if (
    command !== "bold" &&
    command !== "italic" &&
    command !== "code" &&
    command !== "fence"
  )
    return formatLines(snapshot, command);
  const before = text.slice(0, start),
    after = text.slice(end);
  const fence = command === "fence";
  const ticks = "`".repeat(
    Math.max(
      fence ? 3 : 1,
      ...(selected.match(/`+/g) ?? []).map((run) => run.length + 1),
    ),
  );
  const mark = command === "bold" ? "**" : command === "italic" ? "*" : ticks;
  if (
    (command === "bold" || command === "italic") &&
    selected.length > 0 &&
    !selected.startsWith("*") &&
    !selected.endsWith("*") &&
    before.endsWith(mark) &&
    after.startsWith(mark) &&
    before.at(-mark.length - 1) !== "*" &&
    after[mark.length] !== "*"
  )
    return {
      ...snapshot,
      text: before.slice(0, -mark.length) + selected + after.slice(mark.length),
      start: start - mark.length,
      end: end - mark.length,
    };
  const pad =
    command === "code" && (selected.startsWith("`") || selected.endsWith("`"))
      ? " "
      : "";
  const left = fence
    ? (before && !before.endsWith("\n") ? "\n" : "") + mark + "\n"
    : mark + pad;
  const right = fence
    ? "\n" + mark + (after && !after.startsWith("\n") ? "\n" : "")
    : pad + mark;
  return {
    ...snapshot,
    text: before + left + selected + right + after,
    start: start + left.length,
    end: end + left.length,
  };
}

export default function FormatPanel({
  snapshot,
  apply,
  close,
}: {
  snapshot: EditorSnapshot;
  apply: (f: (s: EditorSnapshot) => EditorSnapshot) => void;
  close: () => void;
}) {
  const selection = snapshot.start !== snapshot.end;
  const source = selection
    ? snapshot.text.slice(snapshot.start, snapshot.end)
    : snapshot.text;
  return (
    <section
      className={styles.tray}
      aria-label={t("fmt.format")}
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className={styles.buttons}>
        <p>
          {t(selection ? "fmt.selection" : "fmt.draft")} · {t("fmt.chars")}:{" "}
          {Array.from(source).length} · {t("fmt.words")}:{" "}
          {source.match(/\S+/gu)?.length ?? 0}
        </p>
        <button type="button" className="button" onClick={close}>
          {t("app.close")}
        </button>
      </div>
      <div className={styles.formats}>
        {commands.map((group) => (
          <div key={group[0]}>
            {group.map((command) => (
              <button
                type="button"
                key={command}
                className="button"
                disabled={
                  command === "toggle" &&
                  formatLines(snapshot, command).text === snapshot.text
                }
                onClick={() => apply((s) => formatEdit(s, command))}
              >
                {t(`fmt.${command}`)}
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
