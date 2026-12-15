import type { ReactNode } from "react";
import { fold } from "../lib/text";
import { searchMatchRanges } from "../lib/searchExcerpt";
/** Words to mark in results: what the server matches, minus #labels. */
export function terms(query: string) {
  return (
    query
      .replace(/(^|\s)#\S+/g, " ")
      .match(/[\p{L}\p{N}]+/gu)
      ?.map(fold) ?? []
  );
}
export function highlight(text: string, words: string[]): ReactNode {
  const ranges = searchMatchRanges(text, words);
  if (!ranges.length) return text;
  let before = 0;
  const pieces: ReactNode[] = [];
  for (const [start, end] of ranges) {
    if (start < before) continue;
    pieces.push(
      text.slice(before, start),
      <mark key={start} data-match="">
        {text.slice(start, end)}
      </mark>,
    );
    before = end;
  }
  return [...pieces, text.slice(before)];
}
