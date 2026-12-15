import type { EditorSnapshot } from "./draftWritingRanges";

export type Block =
  | "tasks"
  | "toggle"
  | "bullets"
  | "numbers"
  | "quote"
  | "heading"
  | "subheading"
  | "plain";
const prefix = /^(?:#{1,6}|>|(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?)[ \t]+/;
const task = /^([-*+]|\d{1,9}[.)])([ \t]+)\[([ xX])\](?=[ \t]|$)/;

// A selection ending at the start of a line excludes that line.
export function formatLines(
  snapshot: EditorSnapshot,
  command: Block,
): EditorSnapshot {
  const { text, start, end } = snapshot;
  const from = text.slice(0, start).lastIndexOf("\n") + 1;
  const boundary = text.indexOf("\n", end > start ? end - 1 : end);
  const to = boundary === -1 ? text.length : boundary;
  const rows = text.slice(from, to).split("\n");
  let number = 0;
  const result = rows
    .map((row) => {
      if (!row.trim() && rows.length > 1) return row;
      const value = row.trimStart();
      const indent = row.slice(0, row.length - value.length);
      if (command === "toggle")
        return (
          indent +
          value.replace(
            task,
            (_, bullet, space, tick) =>
              bullet + space + (tick === " " ? "[x]" : "[ ]"),
          )
        );
      if (command === "tasks" && task.test(value)) return row;
      const mark = {
        tasks: "- [ ] ",
        bullets: "- ",
        numbers: ++number + ". ",
        quote: "> ",
        heading: "# ",
        subheading: "## ",
        plain: "",
      }[command];
      return indent + mark + value.replace(prefix, "");
    })
    .join("\n");
  const next = text.slice(0, from) + result + text.slice(to);
  const last = from + result.length;
  return {
    ...snapshot,
    text: next,
    start: start === end ? last : from,
    end: last,
  };
}
