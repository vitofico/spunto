import {
  cleanup,
  render,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { api } from "../src/lib/api";
import { Editor } from "../src/components/core/Editor";
import { writingSections } from "../src/components/core/draftWritingRanges";
import { localPreferenceKey } from "../src/lib/localShortcuts";
import { RelatedSource } from "../src/features/NotePluginPanel";
import { Retrieval } from "../src/features/AskConversation";
import { CompareSource } from "../src/pages/Collections";
import { credentialFacts } from "../src/features/SettingsAccess";
import { ReviewPage } from "../src/features/Review";
import Search from "../src/pages/Search";
import { relatedBlock } from "../src/pages/Note";
import {
  readSavedSearches,
  searchStorageKey,
  searchAddress,
} from "../src/lib/savedSearches";
import type { Note, Plugin } from "../src/lib/types";
const actor = vi.hoisted(() => ({ id: "owner" }));
vi.mock("../src/lib/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/query")>()),
  useOwner: () => actor.id,
  useWorkspaceRole: () => "owner",
  useBrowserOnline: () => true,
}));
let client: QueryClient;
const ask = {
  id: "ask",
  origin: "bundled",
  version: "1.3.1",
  contributes: { commands: [{ id: "ask" }, { id: "clear-conversation" }] },
} as Plugin;
const note = {
  id: "target",
  version: 4,
  title: "Updated",
  body: "Current source",
} as Note;
beforeEach(() => {
  actor.id = "owner";
  localStorage.clear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.spyOn(api, "manifest").mockResolvedValue({
    ui: 1,
    plugins_rev: 1,
    features: ["writing_structure_review"],
    plugins: [ask],
  });
  vi.spyOn(api, "catalog").mockResolvedValue({
    plugins: [ask],
    plugins_rev: 1,
  });
  vi.spyOn(api, "labels").mockResolvedValue({ labels: [], total: 0 });
  vi.spyOn(api, "note").mockResolvedValue(note);
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "/");
});
function wrap(child: ReactNode) {
  return render(
    <QueryClientProvider client={client}>{child}</QueryClientProvider>,
  );
}
function Compose({ initial }: { initial: string }) {
  const [body, setBody] = useState(initial);
  return (
    <Editor
      body={body}
      setBody={setBody}
      writingScope={{ key: "fixture" }}
      onSave={() => {}}
    />
  );
}
const button = (name: string) => screen.getByRole("button", { name });
it("offers complete Markdown sections without splitting oversized code or lists", () => {
  const long = "x".repeat(2400);
  const text = [
    "## One",
    long,
    "## Two",
    long,
    "## Three",
    long,
    "~~~js",
    "//" + "a".repeat(2600),
    "~~~",
    "- " + "b".repeat(1800),
    "- " + "c".repeat(1800),
    "## Final",
    "end",
  ].join("\n\n");
  const sections = writingSections(text);
  expect(sections.map((s) => s.source.split("\n")[0])).toEqual([
    "## One",
    "## Two",
    "## Three",
    "## Final",
  ]);
  for (const s of sections) {
    expect(Array.from(s.source).length).toBeLessThanOrEqual(2500);
    expect(text.slice(s.start, s.end)).toBe(s.source);
  }
});
it("reviews exactly one section, then undoes the replacement", async () => {
  const original = [
    "## Plan\nDo not ship May 4",
    "## Other\n" + "y".repeat(2300),
    "## More\n" + "x".repeat(2000),
    "## End\n" + "m".repeat(2200),
  ].join("\n\n");
  const command = vi
    .spyOn(api, "command")
    .mockResolvedValue({ type: "markdown", text: "## Plan\nDo ship May 5" });
  wrap(<Compose initial={original} />);
  const editor = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.click(await screen.findByRole("button", { name: "Writing tools" }));
  fireEvent.click(screen.getByText("Select a complete section"));
  fireEvent.click(screen.getByRole("button", { name: /^## Plan/ }));
  fireEvent.click(button("Polish"));
  await screen.findByText("Writing suggestion ready");
  expect(command).toHaveBeenCalledTimes(1);
  expect(command.mock.calls[0][2]).toEqual({
    writing: {
      action: "polish",
      draft: "## Plan\nDo not ship May 4",
      preview_structure: true,
    },
  });
  fireEvent.click(button("Writing tools"));
  fireEvent.click(screen.getByText("Changes"));
  expect(document.querySelector("del")?.textContent).toContain("not");
  expect(document.querySelector("ins")?.textContent).toContain("5");
  fireEvent.click(button("Use suggestion"));
  expect(editor.value).toBe(original.replace("not ship May 4", "ship May 5"));
  fireEvent.click(button("Writing tools"));
  fireEvent.click(button("Undo"));
  expect(editor.value).toBe(original);
});
it("keeps a structural change copy-only and leaves the original selection intact", async () => {
  vi.spyOn(api, "command").mockResolvedValue({
    type: "markdown",
    text: "- [ ] read",
    structure_changed: true,
  });
  wrap(<Compose initial="- [x] read" />);
  const field = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.click(await screen.findByRole("button", { name: "Writing tools" }));
  field.setSelectionRange(0, 10);
  fireEvent.click(button("Polish"));
  await screen.findByText("Writing suggestion ready");
  fireEvent.click(button("Writing tools"));
  expect(button("Copy text")).toBeTruthy();
  expect(screen.queryByText("Use suggestion")).toBeNull();
  fireEvent.click(button("Discard"));
  expect(field.value).toBe("- [x] read");
  expect(field.selectionEnd).toBe(10);
});
it("saves a selection locally, inserts today's date and undoes without model calls", async () => {
  const command = vi.spyOn(api, "command");
  const template = "## Log\n- [ ] {{date}}";
  wrap(<Compose initial={"ab" + template} />);
  const field = screen.getByRole("textbox") as HTMLTextAreaElement;
  field.setSelectionRange(2, field.value.length);
  fireEvent.click(button("Templates"));
  fireEvent.change(await screen.findByLabelText("Name"), {
    target: { value: "Journal" },
  });
  fireEvent.click(button("Save selection"));
  fireEvent.click(screen.getByRole("checkbox", { name: /Use today/ }));
  field.setSelectionRange(1, 1);
  fireEvent.click(button("Insert at cursor · Journal"));
  expect(field.value).toMatch(/^a## Log\n- \[ \] \d{4}-\d{2}-\d{2}b/);
  fireEvent.click(button("Undo"));
  expect(field.value).toBe("ab" + template);
  expect(command).not.toHaveBeenCalled();
  expect(localPreferenceKey('["alex","alpha","1"]', "templates")).not.toBe(
    localPreferenceKey('["alex","beta","1"]', "templates"),
  );
});
it("reports unavailable matching only on affected answers and waits for manual retry", () => {
  const retry = vi.fn();
  const view = wrap(
    <Retrieval
      value={{
        retrieval: {
          semantic: "unavailable",
          prior_citations: true,
          collection: true,
        },
      }}
      retry={retry}
    />,
  );
  expect(screen.getByText(/Earlier citations/)).toBeTruthy();
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(button("Try again"));
  expect(retry).toHaveBeenCalledOnce();
  view.unmount();
  wrap(
    <Retrieval
      value={{ retrieval: { semantic: "available" } }}
      retry={retry}
    />,
  );
  expect(screen.queryByText("Try again")).toBeNull();
});
it("loads related paragraph 40 on demand and never displays stale evidence", async () => {
  const command = vi.spyOn(api, "command");
  const passage = vi.spyOn(api, "request").mockResolvedValue({
    id: note.id,
    version: 4,
    paragraph: 40,
    excerpt: "Synthetic passage",
  });
  wrap(<RelatedSource seed={{ ...note, id: "seed" }} id={note.id} />);
  expect(passage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Why related?"));
  const link = await screen.findByText("Open paragraph 40");
  expect(link.getAttribute("href")).toBe("/n/target?paragraph=40&revision=4");
  vi.mocked(api.note).mockResolvedValue({ ...note, version: 5 });
  await client.invalidateQueries({ queryKey: ["plugin-panel"] });
  await waitFor(() =>
    expect(screen.queryByText("Synthetic passage")).toBeNull(),
  );
  expect(command).not.toHaveBeenCalled();
});
it("compares baseline and live collection revisions and hides content on changed access", async () => {
  const history = vi
    .spyOn(api, "history")
    .mockResolvedValue([{ version: 2, body: "Earlier source" }] as never);
  wrap(
    <CompareSource
      source={{
        id: note.id,
        title: "Source",
        version: 4,
        baseline_version: 2,
        status: "changed",
        pinned: false,
      }}
    />,
  );
  expect(history).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Compare"));
  await waitFor(() =>
    expect(document.querySelector("del")?.textContent).toContain("Earlier"),
  );
  vi.mocked(api.note).mockRejectedValue(new Error("unavailable"));
  await client.invalidateQueries({ queryKey: ["history"] });
  await waitFor(() => expect(document.querySelector("del")).toBeNull());
});
it("sends the due request only after opt-in and links to the filtered journal", async () => {
  vi.spyOn(api, "suggestions").mockResolvedValue({ suggestions: [] } as never);
  const command = vi.spyOn(api, "command").mockResolvedValue({ due_count: 2 });
  vi.mocked(api.manifest).mockResolvedValue({
    ui: 1,
    plugins_rev: 1,
    plugins: [{ ...ask, id: "decision-journal" }],
  });
  wrap(<ReviewPage />);
  const toggle = await screen.findByLabelText("Show decisions due for review");
  expect(command).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  expect(
    (await screen.findByText("Decisions due · 2")).getAttribute("href"),
  ).toContain("?due=1");
  expect(command).toHaveBeenCalledWith("decision-journal", "journal", {
    manager: true,
    due: true,
  });
});
it("keeps named searches scoped and reruns the current filters on reopen", async () => {
  vi.spyOn(api, "search").mockResolvedValue({
    hits: [],
    semantic: "off",
    next_cursor: null,
  });
  history.replaceState(
    null,
    "",
    "/search?q=%23project%2Fhome&from=2026-03-04&archived=1",
  );
  const first = wrap(<Search />);
  fireEvent.click(screen.getByText("Saved searches on this browser"));
  fireEvent.change(screen.getByLabelText("Search name"), {
    target: { value: "Home" },
  });
  fireEvent.click(button("Save search"));
  first.unmount();
  actor.id = "different";
  const other = wrap(<Search />);
  expect(screen.queryByText("Home")).toBeNull();
  other.unmount();
  actor.id = "owner";
  history.replaceState(null, "", "/search");
  wrap(<Search />);
  fireEvent.click(screen.getByText("Saved searches on this browser"));
  fireEvent.click(screen.getByRole("link", { name: "Home" }));
  await waitFor(() =>
    expect(new URLSearchParams(location.search).get("q")).toBe("#project/home"),
  );
  expect(new URLSearchParams(location.search).get("from")).toBe("2026-03-04");
  fireEvent.click(button("Delete saved search Home"));
  expect(screen.queryByText("Home")).toBeNull();
});
it("reports and refuses unsupported saved search filters", async () => {
  history.replaceState(null, "", "/search?unsupported=1");
  wrap(<Search />);
  fireEvent.click(screen.getByText("Saved searches on this browser"));
  fireEvent.change(screen.getByLabelText("Search name"), {
    target: { value: "Invalid" },
  });
  expect(
    screen.getByText("Remove unsupported filters before saving."),
  ).toBeTruthy();
  expect(button("Save search")).toHaveProperty("disabled", true);
});
it("describes every grant combination without note text", () => {
  for (const scope of ["read", "write", "status"])
    for (const external_ok of [true, false])
      for (const private_ok of [true, false]) {
        const label = credentialFacts({
          kind: "pat",
          client: "script",
          scope,
          external_ok,
          private_ok,
        })!;
        expect(label.toLowerCase().includes("private")).toBe(
          scope !== "status",
        );
        expect(label.toLowerCase().includes("external")).toBe(
          scope !== "status",
        );
        if (scope !== "status")
          expect(label.toLowerCase()).toContain(
            private_ok ? "includes private" : "excludes private",
          );
      }
});

it("maps a passage after an adjacent heading to the correct rendered block", () => {
  const content = document.createElement("div");
  content.innerHTML =
    "<h1>Heading</h1><p>Paragraph</p><p><strong>Matched</strong> here</p>";
  expect(
    relatedBlock(content, "# Heading\nParagraph\n\n**Matched** here", 2),
  ).toBe(content.children[2]);
  expect(
    relatedBlock(
      content,
      "# Heading\nParagraph\n\n**Matched** here",
      1,
      [10, 9],
    ),
  ).toBe(content.children[1]);
});
it("restores a 500-character accented search after URL encoding", () => {
  const query = searchAddress("q=" + "é".repeat(500));
  localStorage.setItem(
    searchStorageKey("owner"),
    JSON.stringify([{ name: "Long", id: "a", query, pinned: true }]),
  );
  expect(readSavedSearches(localStorage, "owner")[0]?.query).toBe(query);
});
