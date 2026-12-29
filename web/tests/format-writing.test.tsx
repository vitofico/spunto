import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../src/lib/api";
import { Editor } from "../src/components/core/Editor";
import { formatEdit } from "../src/components/core/FormatPanel";
import { localPreferenceKey } from "../src/lib/localShortcuts";
vi.mock("../src/lib/query", async (actual) => ({
  ...(await actual<typeof import("../src/lib/query")>()),
  useOwner: () => "writer",
  useWorkspaceRole: () => "owner",
  useBrowserOnline: () => true,
}));

const snapshot = (text: string, start = 0, end = text.length) => ({
  text,
  start,
  end,
  direction: "backward" as const,
});
it("handles partial lines, blank rows, checked tasks and selection at next-line start", () => {
  const value = snapshot("one\n\n  - [x] two\nthree", 1, 17);
  const tasks = formatEdit(value, "tasks");
  expect(tasks.text).toBe("- [ ] one\n\n  - [x] two\nthree");
  expect(formatEdit(tasks, "toggle").text).toBe(
    "- [x] one\n\n  - [ ] two\nthree",
  );
  expect(formatEdit(tasks, "numbers").text).toBe("1. one\n\n  2. two\nthree");
  expect(formatEdit(tasks, "plain").text).toBe("one\n\n  two\nthree");
  expect(formatEdit(snapshot("\nnext", 0, 0), "heading").text).toBe("# \nnext");
});
it("keeps Unicode intact, fences literal backticks and retains the selected range", () => {
  const original = snapshot("a🌗b", 1, 3);
  const bold = formatEdit(original, "bold");
  expect(bold.text).toBe("a**🌗**b");
  expect(formatEdit(bold, "bold")).toEqual(original);
  expect(formatEdit(snapshot("A", 1), "italic")).toMatchObject({
    text: "A**",
    start: 2,
    end: 2,
  });
  expect(formatEdit(snapshot("`x`"), "code").text).toBe("`` `x` ``");
  expect(formatEdit(snapshot("```\nx"), "fence").text).toBe(
    "````\n```\nx\n````",
  );
  const now = new Date(2026, 1, 4, 8, 2);
  expect(formatEdit(original, "date", now).text).toBe("a🌗2026-02-04b");
  expect(formatEdit(original, "time", now).text).toBe("a🌗08:02b");
});
function Compose() {
  const [body, setBody] = useState("a🌗b");
  return <Editor body={body} setBody={setBody} onSave={() => {}} autoFocus />;
}
const button = (name: string) => screen.getByRole("button", { name });
function open() {
  vi.spyOn(api, "labels").mockResolvedValue({ labels: [], total: 0 });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Compose />
    </QueryClientProvider>,
  );
  const field = screen.getByRole("textbox", {
    name: "New note",
  }) as HTMLTextAreaElement;
  field.setSelectionRange(1, 3, "backward");
  return field;
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});
it("inserts tasks and undoes formatting with direction preserved and no stale undo", async () => {
  const field = open();
  fireEvent.click(button("Add checklist"));
  expect(field.value).toBe("- [ ] a🌗b");
  fireEvent.click(button("Format text · Undo"));
  expect([
    field.value,
    field.selectionStart,
    field.selectionEnd,
    field.selectionDirection,
  ]).toEqual(["a🌗b", 1, 3, "backward"]);
  fireEvent.click(button("Format text"));
  fireEvent.click(await screen.findByRole("button", { name: "Bold" }));
  expect(field.value).toBe("a**🌗**b");
  fireEvent.change(field, { target: { value: "another edit" } });
  expect(
    screen.queryByRole("button", { name: "Format text · Undo" }),
  ).toBeNull();
});
it("filters templates by content, resets empty results and waits for confirmation to remove", async () => {
  const key = localPreferenceKey("writer", "templates");
  const saved = JSON.stringify([["Daily", "Think about the café"]]);
  localStorage.setItem(key, saved);
  open();
  fireEvent.click(button("Templates"));
  const search = await screen.findByRole("searchbox");
  fireEvent.change(search, { target: { value: "THINK ABOUT THE CAFE" } });
  fireEvent.click(button("Delete Daily"));
  expect(localStorage.getItem(key)).toBe(saved);
  fireEvent.click(button("Cancel"));
  fireEvent.change(search, { target: { value: "none" } });
  fireEvent.click(button("No matches · Show all"));
  fireEvent.click(button("Delete Daily"));
  fireEvent.click(button("Confirm removal · Daily"));
  expect(localStorage.getItem(key)).toBe("[]");
});

it("keeps templates another tab saved, shown or not", () => {
  const key = localPreferenceKey("writer", "templates");
  localStorage.setItem(key, JSON.stringify([["Daily", "Think"]]));
  open();
  fireEvent.click(button("Templates"));
  const elsewhere = JSON.stringify([
    ["Daily", "Think"],
    ["Weekly", "Look back"],
  ]);
  localStorage.setItem(key, elsewhere);
  fireEvent.click(button("Delete Daily"));
  fireEvent.click(button("Confirm removal · Daily"));
  expect(localStorage.getItem(key)).toBe(
    JSON.stringify([["Weekly", "Look back"]]),
  );
  expect(button("Delete Weekly")).toBeTruthy();
  localStorage.setItem(key, elsewhere);
  fireEvent(window, new StorageEvent("storage", { key }));
  expect(button("Delete Daily")).toBeTruthy();
});

it("never unwraps an identifier or part of a stronger emphasis run", () => {
  const value = snapshot("user_name_id", 5, 9);
  const result = formatEdit(value, "italic");
  expect(result.text).toBe("user_*name*_id");
  expect(formatEdit(result, "italic")).toEqual(value);
  expect(formatEdit(snapshot("**name**", 2, 6), "italic").text).toBe(
    "***name***",
  );
  expect(formatEdit(snapshot("**", 1, 1), "italic").text).toBe("****");
});
