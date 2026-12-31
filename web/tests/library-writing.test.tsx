import {
  cleanup,
  render,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import { Editor } from "../src/components/core/Editor";
import { writingSections } from "../src/components/core/draftWritingRanges";
import { localPreferenceKey } from "../src/lib/localShortcuts";
import { RelatedSource } from "../src/features/NotePluginPanel";
import { Retrieval } from "../src/features/AskConversation";
import { CompareSource } from "../src/pages/Collections";
import { credentialFacts } from "../src/features/SettingsAccess";
import { ReviewPage } from "../src/features/Review";
import Search from "../src/pages/Search";
import { SavedSearches } from "../src/features/SavedSearches";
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
it("says why a suggestion failed and offers Retry only when it can help", async () => {
  const command = vi
    .spyOn(api, "command")
    .mockRejectedValueOnce(
      new ApiError(429, "rate_limited", undefined, "Wait a little."),
    )
    .mockRejectedValueOnce(
      new ApiError(
        429,
        "ai_quota_exhausted",
        undefined,
        "The monthly allowance is used up.",
      ),
    );
  wrap(<Compose initial="A short draft." />);
  fireEvent.click(await screen.findByRole("button", { name: "Writing tools" }));
  fireEvent.click(button("Polish"));
  await waitFor(() => expect(command).toHaveBeenCalledTimes(1));
  fireEvent.click(button("Writing tools"));
  await screen.findByText("Wait a little.");
  fireEvent.click(button("Try again"));
  await waitFor(() => expect(command).toHaveBeenCalledTimes(2));
  fireEvent.click(button("Writing tools"));
  await screen.findByText("The monthly allowance is used up.");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(button("Back")).toBeTruthy();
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
  // These names are on people's devices already.
  expect(localPreferenceKey('["alex","alpha","1"]', "templates")).toBe(
    "spunto:templates:%5B%22alex%22%2C%22alpha%22%5D",
  );
  expect(localPreferenceKey("solo-owner", "review")).toBe(
    "spunto:review:solo-owner",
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
it("offers another try when related evidence could not be loaded", async () => {
  const passage = vi
    .spyOn(api, "request")
    .mockRejectedValueOnce(new ApiError(503, "request_failed"))
    .mockRejectedValueOnce(new ApiError(404, "not_found"));
  wrap(<RelatedSource seed={{ ...note, id: "seed" }} id={note.id} />);
  fireEvent.click(screen.getByText("Why related?"));
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Note unavailable")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(passage).toHaveBeenCalledTimes(2);
});
it("keeps the review list when refreshing it fails", async () => {
  vi.mocked(api.manifest).mockResolvedValue({
    ui: 1,
    plugins_rev: 1,
    plugins: [{ ...ask, state: "enabled", switch: "on" }],
  });
  const suggestions = vi.spyOn(api, "suggestions").mockResolvedValue({
    suggestions: [
      {
        id: "one",
        plugin: "ask",
        note_id: null,
        note_version: null,
        action: "label_change",
        payload: { old: "ideas", new: "thoughts" },
        reason: "Bring the labels together",
        status: "pending",
      },
    ],
  } as unknown as Awaited<ReturnType<typeof api.suggestions>>);
  wrap(<ReviewPage />);
  expect(await screen.findByText("Bring the labels together")).toBeTruthy();
  suggestions.mockRejectedValue(new Error("Server away"));
  await client.invalidateQueries({ queryKey: ["suggestions"] });
  expect(await screen.findByText("Server away")).toBeTruthy();
  expect(screen.getByText("Bring the labels together")).toBeTruthy();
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
  fireEvent.click(button("Rename · Home"));
  fireEvent.change(screen.getByLabelText("Search name"), {
    target: { value: "Kitchen" },
  });
  fireEvent.click(button("Save"));
  expect(
    screen.getByRole("link", { name: "Kitchen" }).getAttribute("href"),
  ).toContain("archived=1");
  fireEvent.change(screen.getByLabelText("Search name"), {
    target: { value: "kitchen" },
  });
  expect(button("Save search")).toHaveProperty("disabled", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  fireEvent.click(button("Delete saved search Kitchen"));
  expect(
    screen.getByRole("dialog", { name: "Delete this saved search?" }),
  ).toBeTruthy();
  fireEvent.click(button("Delete"));
  expect(screen.queryByText("Kitchen")).toBeNull();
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

it("repairs inverted dates without dropping query, archive or sort", async () => {
  vi.spyOn(api, "search").mockResolvedValue({
    hits: [],
    next_cursor: null,
    semantic: "off",
  });
  history.replaceState(
    null,
    "",
    "/search?q=rail&archived=1&sort=recent&from=2028-03-01&to=2028-02-28",
  );
  wrap(<Search />);
  fireEvent.click(button("Swap dates"));
  expect(await screen.findByText("Days (UTC) · 3")).toBeTruthy();
  fireEvent.click(button("Clear start date"));
  expect(location.search).toBe("?q=rail&archived=1&sort=recent&to=2028-03-01");
  fireEvent.click(
    await screen.findByRole("button", { name: "Search all dates" }),
  );
  expect(location.search).toBe("?q=rail&archived=1&sort=recent");
  fireEvent.click(button("Clear search"));
  expect(screen.getByLabelText("Search notes")).toBe(document.activeElement);
});
it("keeps an overlong AI instruction editable and blocks keyboard submission", async () => {
  const command = vi.spyOn(api, "command");
  wrap(<Compose initial="Test" />);
  fireEvent.click(await screen.findByRole("button", { name: "Writing tools" }));
  fireEvent.click(button("Translate"));
  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Target language",
  });
  fireEvent.change(input, { target: { value: "🌗".repeat(81) } });
  expect(input.value).toBe("🌗".repeat(81));
  expect(screen.getByText("Characters over limit: 1")).toBeTruthy();
  expect((button("Generate preview") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.submit(input.form!);
  expect(command).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "Italian" } });
  expect((button("Generate preview") as HTMLButtonElement).disabled).toBe(
    false,
  );
});
it("distinguishes instruction-only writing at the caret from other tools using the draft", async () => {
  const command = vi
    .spyOn(api, "command")
    .mockResolvedValue({ type: "markdown", text: "A new idea" });
  wrap(<Compose initial="Test" />);
  fireEvent.click(await screen.findByRole("button", { name: "Writing tools" }));
  expect(screen.getByText("Help write · No draft text is sent.")).toBeTruthy();
  expect(
    screen.getByText(/Other tools · Whole draft · Characters: 4/),
  ).toBeTruthy();
  fireEvent.click(button("Help write"));
  expect(screen.getByText("No draft text is sent.")).toBeTruthy();
  fireEvent.change(
    screen.getByRole("textbox", { name: "What would you like to write?" }),
    { target: { value: "A line" } },
  );
  fireEvent.click(button("Generate preview"));
  await waitFor(() => expect(command).toHaveBeenCalledTimes(1));
  expect(command.mock.calls[0][2]).toMatchObject({
    writing: { action: "write", draft: "", instruction: "A line" },
  });
});

it("counts supplementary characters once for search and saved search validation", async () => {
  const full = "🦊".repeat(500);
  const search = vi
    .spyOn(api, "search")
    .mockResolvedValue({ hits: [], next_cursor: null, semantic: "off" });
  history.replaceState(null, "", "/search");
  wrap(<Search />);
  const input = screen.getByLabelText("Search notes");
  fireEvent.change(input, { target: { value: full } });
  expect(screen.getByText("500 / 500")).toBeTruthy();
  fireEvent.submit(screen.getByRole("search"));
  await waitFor(() =>
    expect(search).toHaveBeenCalledWith(
      full,
      expect.anything(),
      expect.anything(),
    ),
  );
  fireEvent.change(input, { target: { value: full + "x" } });
  expect(
    screen.getByText("Searches can be up to 500 characters. This one has 501."),
  ).toBeTruthy();
  fireEvent.submit(screen.getByRole("search"));
  expect(new URLSearchParams(location.search).get("q")).toBe(full);
  const entries = [full, full + "x"].map((text, index) => ({
    id: String(index),
    name: "Search " + index,
    query: searchAddress("q=" + text),
    pinned: true,
  }));
  localStorage.setItem(searchStorageKey("owner"), JSON.stringify(entries));
  expect(readSavedSearches(localStorage, "owner")).toEqual([entries[0]]);
});
it("moves focus to the next saved search after a removal, then to the disclosure", async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  localStorage.setItem(
    searchStorageKey("owner"),
    JSON.stringify(
      ["One", "Two"].map((name) => ({
        id: name,
        name,
        query: "/search?q=" + name,
        pinned: false,
      })),
    ),
  );
  wrap(<SavedSearches search="q=idea" />);
  document.querySelector("details")!.open = true;
  const remove = (name: string) => {
    const opener = button(`Delete saved search ${name}`);
    opener.focus();
    fireEvent.click(opener);
    const confirm = within(screen.getByRole("dialog"))
      .getAllByRole("button")
      .at(-1)!;
    confirm.focus();
    fireEvent.click(confirm);
  };
  remove("One");
  expect(document.activeElement).toBe(button("Delete saved search Two"));
  remove("Two");
  expect(document.activeElement?.tagName).toBe("SUMMARY");
});

it("saves only searches with words, and says when the rail is full of pins", () => {
  const { rerender } = wrap(<SavedSearches search="from=2026-03-04" />);
  const show = (search: string) =>
    rerender(
      <QueryClientProvider client={client}>
        <SavedSearches search={search} />
      </QueryClientProvider>,
    );
  const save = (name: string) => {
    fireEvent.change(screen.getByLabelText("Search name"), {
      target: { value: name },
    });
    fireEvent.click(button("Save search"));
  };
  fireEvent.click(screen.getByText("Saved searches on this browser"));
  save("Dates only");
  expect(button("Save search")).toHaveProperty("disabled", true);
  expect(screen.getByText("Enter search words before saving.")).toBeTruthy();
  for (const name of ["One", "Two", "Three", "Four", "Five"]) {
    show("q=" + name);
    save(name);
  }
  expect(
    readSavedSearches(localStorage, "owner").every((item) => item.pinned),
  ).toBe(true);
  expect(
    screen.getByText(/The rail shows 5 pinned searches at most/),
  ).toBeTruthy();
  save("Six");
  expect(
    readSavedSearches(localStorage, "owner").map((item) => item.pinned),
  ).toEqual([true, true, true, true, true, false]);
  const boxes = () => screen.getAllByRole<HTMLInputElement>("checkbox");
  expect(boxes()[5].disabled).toBe(true);
  fireEvent.click(boxes()[0]);
  expect(boxes().every((box) => !box.disabled)).toBe(true);
  expect(screen.queryByText(/The rail shows/)).toBeNull();
});

it("finds a saved search without typing its accents", () => {
  localStorage.setItem(
    searchStorageKey(actor.id),
    JSON.stringify(
      ["Résumés", "Travel", "Recipes", "Garden", "Books"].map((name) => ({
        id: name,
        name,
        query: "/search?q=" + name.length,
        pinned: false,
      })),
    ),
  );
  wrap(<SavedSearches search="" />);
  fireEvent.change(screen.getByRole("searchbox", { hidden: true }), {
    target: { value: "resume" },
  });
  expect(
    screen
      .getAllByRole("link", { hidden: true })
      .map((link) => link.textContent),
  ).toEqual(["Résumés"]);
});
