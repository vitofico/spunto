/** Small token highlighter only; rendered Markdown always comes sanitized from the server. */
export function caseFold(text: string) {
  return text
    .toLowerCase()
    .replaceAll("µ", "μ")
    .replaceAll("ß", "ss")
    .replaceAll("ς", "σ")
    .replaceAll("ſ", "s")
    .replace(
      /[ﬀ-ﬆ]/g,
      (char) =>
        ({ ﬀ: "ff", ﬁ: "fi", ﬂ: "fl", ﬃ: "ffi", ﬄ: "ffl", ﬅ: "st", ﬆ: "st" })[
          char
        ]!,
    );
}
export function labelKey(path: string) {
  return caseFold(path.normalize("NFC"));
}

export function fold(text: string) {
  return caseFold(text.normalize("NFKD").replace(/\p{M}/gu, ""));
}
export interface LabelToken {
  path: string;
  key: string;
  start: number;
  end: number;
}
function escaped(body: string, at: number) {
  let count = 0;
  while (at > 0 && body[--at] === "\\") count++;
  return count % 2 === 1;
}
export function codeMask(body: string) {
  const mask = new Uint8Array(body.length);
  let fence = "";
  let length = 0;
  let offset = 0;
  for (const line of body.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const marker = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/.exec(line);
    if (fence) {
      mask.fill(1, offset, offset + line.length);
      if (
        marker &&
        marker[1]![0] === fence &&
        marker[1]!.length >= length &&
        !marker[2]!.trim()
      )
        fence = "";
    } else if (marker && (marker[1]![0] === "~" || !marker[2]!.includes("`"))) {
      fence = marker[1]![0]!;
      length = marker[1]!.length;
      mask.fill(1, offset, offset + line.length);
    }
    offset += line.length;
  }
  const runs = [...body.matchAll(/`+/g)];
  for (let i = 0; i < runs.length; i++) {
    const open = runs[i]!;
    if (mask[open.index] || escaped(body, open.index)) continue;
    for (let j = i + 1; j < runs.length; j++) {
      const close = runs[j]!;
      if (
        mask[close.index] ||
        /\n[ \t\r]*\n/.test(body.slice(runs[j - 1]!.index, close.index))
      )
        break;
      if (open[0].length === close[0].length) {
        mask.fill(1, open.index, close.index + close[0].length);
        i = j;
        break;
      }
    }
  }
  return mask;
}
// Unicode 16 Digit characters beyond Decimal_Number, matching Python str.isdigit.
const labelDigit =
  /[\p{Nd}²³¹፩፪፫፬፭፮፯፰፱᧚⁰⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉①②③④⑤⑥⑦⑧⑨⑴⑵⑶⑷⑸⑹⑺⑻⑼⒈⒉⒊⒋⒌⒍⒎⒏⒐⓪⓵⓶⓷⓸⓹⓺⓻⓼⓽⓿❶❷❸❹❺❻❼❽❾➀➁➂➃➄➅➆➇➈➊➋➌➍➎➏➐➑➒𐩀𐩁𐩂𐩃𐹠𐹡𐹢𐹣𐹤𐹥𐹦𐹧𐹨𑁒𑁓𑁔𑁕𑁖𑁗𑁘𑁙𑁚🄀🄁🄂🄃🄄🄅🄆🄇🄈🄉🄊]/u;
export function labelTokens(body: string): LabelToken[] {
  const mask = codeMask(body);
  const result: LabelToken[] = [];
  for (let at = 0; at < body.length; at++) {
    if (
      body[at] !== "#" ||
      mask[at] ||
      (at > 0 && !/[\s([]/.test(body[at - 1]!))
    )
      continue;
    let end = at + 1;
    while (end < body.length && !mask[end]) {
      const char = String.fromCodePoint(body.codePointAt(end)!);
      if (!/[\p{L}\p{M}_\-/]/u.test(char) && !labelDigit.test(char)) break;
      end += char.length;
    }
    const path = body.slice(at + 1, end).normalize("NFC");
    const segments = path.split("/");
    if (
      [...path].length <= 128 &&
      segments.length <= 5 &&
      ![...segments[0]!].every((c) => labelDigit.test(c)) &&
      segments.every(
        (part) =>
          !!part &&
          [...part].every((c) => /[\p{L}_-]/u.test(c) || labelDigit.test(c)),
      )
    )
      result.push({ path, key: caseFold(path), start: at, end });
    at = end - 1;
  }
  return result;
}
export function appendLabel(body: string, label: string) {
  const key = labelKey(label);
  const sameLine = body.trimEnd() + " #" + label;
  if (labelTokens(sameLine).some((t) => t.key === key)) return sameLine;
  const withTag = body + (body.endsWith("\n") ? "" : "\n") + "#" + label;
  return labelTokens(withTag).some((t) => t.key === key)
    ? withTag
    : "#" + label + "\n\n" + body;
}
export function toggleCheckbox(body: string, index: number) {
  if (!Number.isInteger(index) || index < 0) return body;
  const mask = codeMask(body);
  const matches = [
    ...body.matchAll(/^\s*(?:[-+*]|\d+[.)])\s+\[([ xX])\](?=\s)/gm),
  ].filter((match) => !mask[match.index]);
  const token = matches[index];
  if (!token) return body;
  const position = token.index + token[0].lastIndexOf("[") + 1;
  return (
    body.slice(0, position) +
    (token[1] === " " ? "x" : " ") +
    body.slice(position + 1)
  );
}
export type DiffLine = { kind: "same" | "add" | "del"; text: string };
/** Line diff (longest common subsequence) between two texts; very large changes fall back to remove-then-add. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split("\n"),
    b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  const x = a.slice(start, a.length - end),
    y = b.slice(start, b.length - end);
  const same = (text: string): DiffLine => ({ kind: "same", text });
  const del = (text: string): DiffLine => ({ kind: "del", text });
  const add = (text: string): DiffLine => ({ kind: "add", text });
  const middle: DiffLine[] = [];
  if (!x.length || !y.length || x.length * y.length > 1_000_000) {
    for (const line of x) middle.push(del(line));
    for (const line of y) middle.push(add(line));
  } else {
    const table = Array.from(
      { length: x.length + 1 },
      () => new Uint32Array(y.length + 1),
    );
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        table[i]![j] =
          x[i] === y[j]
            ? table[i + 1]![j + 1]! + 1
            : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    let i = 0,
      j = 0;
    while (i < x.length && j < y.length)
      if (x[i] === y[j]) (middle.push(same(x[i++]!)), j++);
      else if (table[i + 1]![j]! >= table[i]![j + 1]!)
        middle.push(del(x[i++]!));
      else middle.push(add(y[j++]!));
    for (; i < x.length; i++) middle.push(del(x[i]!));
    for (; j < y.length; j++) middle.push(add(y[j]!));
  }
  return [
    ...a.slice(0, start).map(same),
    ...middle,
    ...a.slice(a.length - end).map(same),
  ];
}
/** Keeps `context` unchanged lines around each change; longer unchanged runs become one count. */
export function compactDiff(lines: DiffLine[], context = 2) {
  const near = lines.map((_, index) =>
    lines
      .slice(Math.max(0, index - context), index + context + 1)
      .some((line) => line.kind !== "same"),
  );
  const result: (DiffLine | { kind: "skip"; count: number })[] = [];
  lines.forEach((line, index) => {
    if (line.kind !== "same" || near[index]) result.push(line);
    else if (result.at(-1)?.kind === "skip")
      (result.at(-1) as { count: number }).count++;
    else result.push({ kind: "skip", count: 1 });
  });
  return result;
}
/** The notes a rendered body links to, in reading order, each once. */
export function noteLinkIds(html: string | null | undefined) {
  const ids = new Set<string>();
  for (const match of (html ?? "").matchAll(
    /<a\b[^>]*\shref="\/n\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})"/gi,
  ))
    ids.add(match[1].toLowerCase());
  return [...ids];
}
/** Emphasis, code and strikethrough without their marks. */
export function stripMarks(text: string) {
  return text
    .replace(/(?<!\\)\*{1,3}(?!\s)([^*\n]+)(?<!\s)\*{1,3}/g, "$1")
    .replace(/(?<![\w\\])_{1,3}([^_\n]+)_{1,3}(?!\w)/g, "$1")
    .replace(/(?<!\\)`+([^`\n]+)`+/g, "$1")
    .replace(/(?<!\\)~~(.+?)~~/g, "$1");
}
/** What to call a note where it is only listed, and one line of what it says. */
export function noteSummary(note: { title: string; body: string }) {
  const title = note.title.replace(/\s+/g, " ").trim();
  const text = stripMarks(
    note.body
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(
        /^\s*(?:#{1,6}\s+|>\s*|(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s*)?)/gm,
        "",
      ),
  )
    .replace(/\s+/g, " ")
    .trim();
  if (!title)
    return {
      name: text.length > 60 ? text.slice(0, 60) + "…" : text,
      excerpt: "",
    };
  return {
    name: title,
    excerpt: (text.startsWith(title) ? text.slice(title.length) : text)
      .trim()
      .slice(0, 160),
  };
}
