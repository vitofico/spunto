import { ToastProvider } from "../src/components/core/Toast";
import { decisionStatus } from "../src/features/decisionJournalData";
import { SnapshotDecision } from "../src/pages/ThinkingDesk";
import CommandProposal from "../src/features/CommandProposal";
import DecisionManager from "../src/features/DecisionManager";
import CommandResult from "../src/features/CommandResult";
import { DecisionNoteActions } from "../src/features/DecisionJournal";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router, useLocation } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import { setLanguage } from "../src/lib/i18n";
import { PaletteCommands, SlashCommands } from "../src/features/Slots";
import type { Note, Plugin, Schema } from "../src/lib/types";

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  vi.spyOn(api, "createNote").mockResolvedValue({} as never);
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});
const wrap = (element: React.ReactNode) => (
  <QueryClientProvider client={client}>{element}</QueryClientProvider>
);
const form = (revision: number, rationale: string) => ({
  type: "form",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["pack_id", "revision", "rationale"],
    properties: {
      pack_id: { type: "string", default: "pack-a", title: "Pack" },
      revision: {
        type: "integer",
        default: revision,
        minimum: 1,
        title: "Revision",
      },
      rationale: {
        type: "string",
        default: rationale,
        maxLength: 600,
        title: "Rationale",
      },
    },
  } satisfies Schema,
});

it("submits a returned edit form to its current command and replaces old defaults", async () => {
  const command = vi
    .spyOn(api, "command")
    .mockResolvedValueOnce(form(2, "Current reasoning"))
    .mockResolvedValueOnce(form(3, "Fresh server reasoning"))
    .mockResolvedValueOnce({ type: "text", text: "Saved" });
  render(
    wrap(
      <CommandResult
        value={{
          type: "command",
          id: "edit",
          args: { pack_id: "pack-a" },
          title: "Edit pack",
        }}
        origin={{ plugin: "context-packs", command: "packs", args: {} }}
      />,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit pack" }));
  const field = await screen.findByLabelText("Rationale");
  expect(field.tagName).toBe("TEXTAREA");
  expect(screen.queryByLabelText("Pack")).toBeNull();
  expect(screen.queryByLabelText("Revision")).toBeNull();
  fireEvent.change(field, { target: { value: "First line\nSecond line" } });
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() =>
    expect(command).toHaveBeenNthCalledWith(2, "context-packs", "edit", {
      pack_id: "pack-a",
      revision: 2,
      rationale: "First line\nSecond line",
    }),
  );
  await waitFor(() =>
    expect(
      (screen.getByLabelText("Rationale") as HTMLTextAreaElement).value,
    ).toBe("Fresh server reasoning"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() =>
    expect(command).toHaveBeenNthCalledWith(3, "context-packs", "edit", {
      pack_id: "pack-a",
      revision: 3,
      rationale: "Fresh server reasoning",
    }),
  );
  expect(await screen.findByText("Saved")).toBeTruthy();
});

it("ignores an old command response after the result changes to another plugin", async () => {
  let finish!: (value: unknown) => void;
  vi.spyOn(api, "command").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const old = { plugin: "context-packs", command: "packs", args: {} };
  const view = render(
    wrap(
      <CommandResult
        value={{ type: "command", id: "edit", title: "Edit pack" }}
        origin={old}
      />,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit pack" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  view.rerender(
    wrap(
      <CommandResult
        value={{ type: "text", text: "Current journal" }}
        origin={{ plugin: "decision-journal", command: "journal" }}
      />,
    ),
  );
  await act(async () => {
    finish({ type: "text", text: "Obsolete pack" });
  });
  expect(screen.getByText("Current journal")).toBeTruthy();
  expect(screen.queryByText("Obsolete pack")).toBeNull();
});

function manifest(...plugins: Partial<Plugin>[]) {
  client.setQueryData(["manifest"], {
    ui: 1,
    plugins_rev: 1,
    plugins: plugins.map((p, position) => ({
      name: p.id,
      version: "1",
      description: "",
      category: "develop",
      kind: "server",
      permissions: [],
      state: "enabled",
      switch: "on",
      position,
      ...p,
    })),
  });
}

it("keeps grounded decision wording and submits an existing update only after confirmation", async () => {
  client.setQueryDefaults(["manifest"], { refetchOnMount: false });
  manifest(
    {
      id: "decision-journal",
      version: "1.1.0",
      origin: "bundled",
      creates: "owner",
    },
    { id: "note-assist", version: "1.0.0", origin: "bundled" },
  );
  const evidence = {
    id: "synthetic-source",
    title: "Synthetic test report",
    version: 3,
    fingerprint: "x".repeat(64),
    passage: "The controlled test took three minutes.",
  };
  const match = {
    id: "existing-decision",
    title: "Baseline backup",
    version: 1,
    fingerprint: "y".repeat(64),
    passage: "Use a backup before changes.",
  };
  const call = vi.spyOn(api, "request").mockResolvedValue({
    draft: { decision: "A model must not replace the owner's choice." },
    matches: [match],
    sources: [evidence],
  });
  const command = vi
    .spyOn(api, "command")
    .mockImplementation(async (_plugin, action, args) => {
      if (action === "journal")
        return { type: "text", text: "No decisions yet." };
      if (action === "review-decision" && args?.outcome == null)
        return {
          type: "form",
          schema: {
            type: "object",
            properties: {
              note_id: { type: "string", default: match.id },
              base_version: { type: "integer", default: 5 },
              request_id: {
                type: "string",
                default: "synthetic-review-request",
              },
              outcome: { type: "string", maxLength: 1600 },
              status: { type: "string", enum: ["open", "closed"] },
            },
            required: [
              "note_id",
              "base_version",
              "request_id",
              "outcome",
              "status",
            ],
          },
        };
      return { type: "text", text: "Outcome saved" };
    });
  const phrase = "Use a separate backup for the test.";
  render(wrap(<DecisionManager />));
  fireEvent.change(screen.getByLabelText("What did you decide?"), {
    target: { value: phrase },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByText(evidence.passage);
  expect(call).toHaveBeenCalledWith("/api/v1/note-assist/decisions", {
    method: "POST",
    body: { phrase },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Update Baseline backup" }),
  );
  const field = await screen.findByLabelText("What happened or changed?");
  expect((field as HTMLTextAreaElement).value).toBe(phrase);
  expect(
    command.mock.calls.filter(
      ([, action, args]) => action === "review-decision" && args?.outcome,
    ),
  ).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Record outcome" }));
  await waitFor(() =>
    expect(command).toHaveBeenCalledWith(
      "decision-journal",
      "review-decision",
      expect.objectContaining({
        outcome: phrase,
        note_id: match.id,
        status: "open",
        base_version: 5,
        evidence: {
          [match.id]: {
            version: match.version,
            fingerprint: match.fingerprint,
          },
          [evidence.id]: {
            version: evidence.version,
            fingerprint: evidence.fingerprint,
          },
        },
      }),
    ),
  );
});

it("configures a translation, previews it, changes languages and saves the linked note explicitly", async () => {
  await setLanguage("it");
  client.setQueryDefaults(["manifest"], { refetchOnMount: false });
  manifest({
    id: "translate",
    origin: "bundled",
    creates: "machine",
    contributes: {
      commands: [
        { id: "translate", title: "Translate", where: ["note-actions"] },
        { id: "save-translation", title: "Save as note", where: [] },
      ],
    },
  });
  const translationForm = (source: string, target: string) => ({
    type: "form",
    schema: {
      type: "object",
      required: ["note_id", "source_language", "language"],
      properties: {
        note_id: { type: "string", default: "source-note" },
        source_language: {
          type: "string",
          title: "Lingua di origine",
          default: source,
          enum: ["auto", "en", "it", "es", "fr", "de"],
        },
        language: {
          type: "string",
          title: "Traduci in",
          default: target,
          enum: ["en", "it", "es", "fr", "de"],
        },
      },
    } satisfies Schema,
  });
  const preview = (body: string, receipt: string) => ({
    ui: 1,
    preview_html: `<p>${body}</p><a href="/n/related-note">Nota collegata</a>`,
    items: [
      {
        type: "markdown",
        text: body.slice(0, 3),
        html: `<p>${body.slice(0, 3)}</p>`,
      },
      {
        type: "markdown",
        text: body.slice(3),
        html: `<p>${body.slice(3)}</p>`,
      },
      {
        type: "command",
        id: "translate",
        args: { note_id: "source-note" },
        title: "Cambia lingue",
      },
      {
        type: "command",
        id: "save-translation",
        args: { result_id: receipt },
        title: "Salva come nota",
      },
    ],
  });
  const command = vi
    .spyOn(api, "command")
    .mockResolvedValueOnce(preview("Bonjour", "first-preview"))
    .mockResolvedValueOnce(translationForm("en", "fr"))
    .mockResolvedValueOnce(preview("Hallo", "second-preview"))
    .mockResolvedValueOnce({ type: "text", text: "Traduzione salvata" });
  const pick = (label: string, choice: string) => {
    const select = screen.getByRole<HTMLSelectElement>("combobox", {
      name: label,
    });
    const option = within(select).getByRole<HTMLOptionElement>("option", {
      name: choice,
    });
    fireEvent.change(select, { target: { value: option.value } });
  };
  try {
    render(
      wrap(
        <CommandResult
          value={translationForm("auto", "it")}
          origin={{
            plugin: "translate",
            command: "translate",
            args: { note_id: "source-note" },
          }}
        />,
      ),
    );
    await screen.findByRole("option", {
      name: "Rilevamento automatico",
      selected: true,
    });
    expect(screen.queryByDisplayValue("source-note")).toBeNull();
    expect(command).not.toHaveBeenCalled();
    pick("Lingua di origine", "inglese");
    pick("Traduci in", "francese");
    fireEvent.click(screen.getByRole("button", { name: "Traduci" }));
    expect(await screen.findByText("Anteprima in francese")).toBeTruthy();
    expect(screen.getByText("Bonjour")).toBeTruthy();
    expect(screen.queryByText("Bon")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Nota collegata" }).getAttribute("href"),
    ).toBe("/n/related-note");
    expect(command).toHaveBeenNthCalledWith(1, "translate", "translate", {
      note_id: "source-note",
      source_language: "en",
      language: "fr",
    });
    fireEvent.click(screen.getByRole("button", { name: "Cambia lingue" }));
    await screen.findByRole("option", { name: "francese", selected: true });
    pick("Traduci in", "tedesco");
    fireEvent.click(screen.getByRole("button", { name: "Traduci" }));
    expect(await screen.findByText("Hallo")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Salva come nota" }));
    expect(await screen.findByText("Traduzione salvata")).toBeTruthy();
    expect(command).toHaveBeenNthCalledWith(
      4,
      "translate",
      "save-translation",
      { result_id: "second-preview" },
    );
    expect(api.createNote).not.toHaveBeenCalled();
  } finally {
    cleanup();
    await setLanguage("en");
  }
});

function decisionPanel(id: string, summary: string) {
  return {
    ui: 1,
    items: [
      { type: "text", text: summary },
      { type: "notes", ids: [id] },
    ],
  };
}

function decisionFixture(id: string) {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const key = ["plugin-panel", "decision-journal", id, "en"];
  client.setQueryDefaults(key, { refetchOnMount: false });
  client.setQueryData(key, decisionPanel(id, "Reviewed"));
  return {
    key,
    note: {
      id,
      annotations: [{ plugin: "decision-journal", kind: "member:journal" }],
    } as Note,
  };
}

it("keeps an open decision history request independent of live panel invalidation", async () => {
  manifest({ id: "decision-journal" });
  client.setQueryDefaults(["manifest"], { refetchOnMount: false });
  const { key, note } = decisionFixture("decision-a");
  let resolveHistory!: (history: unknown) => void;
  const command = vi
    .spyOn(api, "command")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        }),
    )
    .mockResolvedValueOnce(decisionPanel(note.id, "Reviewed"));
  render(wrap(<DecisionNoteActions note={note} editing={false} />));
  fireEvent.click(screen.getByRole("button", { name: "Review history" }));
  await waitFor(() => expect(command).toHaveBeenCalledTimes(1));
  await act(async () => {
    await client.invalidateQueries({ queryKey: key });
    resolveHistory(decisionPanel(note.id, "Open · Review on 2030-03-01"));
  });
  const history = within(
    screen.getByRole("dialog", { name: "Review history" }),
  );
  expect(
    await history.findByText(/Open for follow-up.*Review on/),
  ).toBeTruthy();
  expect(history.queryByRole("alert")).toBeNull();
});

it("discards closed decision history and opens the current cached history offline", async () => {
  manifest({ id: "decision-journal" });
  client.setQueryDefaults(["manifest"], { refetchOnMount: false });
  const first = decisionFixture("decision-a");
  const next = decisionFixture("decision-b");
  let resolveFirst!: (history: unknown) => void;
  const command = vi.spyOn(api, "command").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
  );
  const view = render(
    wrap(<DecisionNoteActions note={first.note} editing={false} />),
  );
  fireEvent.click(screen.getByRole("button", { name: "Review history" }));
  await waitFor(() => expect(command).toHaveBeenCalledTimes(1));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }),
  );
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  view.rerender(wrap(<DecisionNoteActions note={next.note} editing={false} />));
  fireEvent.click(screen.getByRole("button", { name: "Review history" }));
  await act(async () => {
    resolveFirst(decisionPanel(first.note.id, "Open · Review on 2030-03-01"));
  });
  const history = within(
    screen.getByRole("dialog", { name: "Review history" }),
  );
  expect(await history.findByText("Reviewed")).toBeTruthy();
  expect(history.queryByText(/Open for follow-up/)).toBeNull();
  expect(command).toHaveBeenCalledTimes(1);
});

it.each([
  ["context-packs", "owner"],
  ["decision-journal", "owner"],
  ["unknown-plugin", undefined],
] as const)(
  "keeps %s out of the generic public-note save path",
  (plugin, creates) => {
    if (creates) manifest({ id: plugin, creates });
    render(
      wrap(
        <CommandResult
          value={{ type: "markdown", text: "Curated private context" }}
          origin={{ plugin, command: "show" }}
        />,
      ),
    );
    expect(screen.getByRole("button", { name: "Copy text" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save as note" })).toBeNull();
    fireEvent.keyDown(document, { key: "s", ctrlKey: true });
    expect(api.createNote).not.toHaveBeenCalled();
  },
);

it("offers Save as note for a plugin that creates no notes and links to the new note", async () => {
  manifest({ id: "summary" });
  vi.mocked(api.createNote).mockResolvedValue({ id: "fresh" } as never);
  const open = vi.fn();
  const memory = memoryLocation();
  render(
    wrap(
      <Router hook={memory.hook}>
        <CommandResult
          value={{ type: "text", text: "Plain result" }}
          origin={{ plugin: "summary", command: "show" }}
          onOpenNote={open}
        />
      </Router>,
    ),
  );
  fireEvent.keyDown(document, { key: "s", ctrlKey: true });
  const link = await screen.findByRole("link", { name: "Open note" });
  expect(link.getAttribute("href")).toBe("/n/fresh");
  fireEvent.click(link, { metaKey: true });
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(link);
  expect(open).toHaveBeenCalledOnce();
  expect(api.createNote).toHaveBeenCalledWith(
    "Plain result",
    expect.any(String),
  );
});

it("focuses the result and presents visible note references as a navigable list", async () => {
  manifest({
    id: "context-packs",
    name: "Context packs",
    contributes: {
      commands: [{ id: "show", title: "Open context pack", where: [] }],
    },
  });
  const memory = memoryLocation();
  function Location() {
    const [location] = useLocation();
    return <output>{location}</output>;
  }
  vi.spyOn(api, "note").mockImplementation(async (id) => {
    if (id === "missing") throw new ApiError(404, "not_found");
    return { id, title: "Source note" } as never;
  });
  const open = vi.fn();
  render(
    wrap(
      <Router hook={memory.hook}>
        <Location />
        <CommandResult
          value={{
            ui: 1,
            items: [
              { type: "text", text: "Sources selected" },
              {
                type: "notes",
                items: [
                  { id: "source", reason: "Referenced context" },
                  "missing",
                ],
              },
            ],
          }}
          onOpenNote={open}
          onDismiss={() => {}}
          surroundingTitle="Context pack"
          origin={{ plugin: "context-packs", command: "show" }}
        />
      </Router>,
    ),
  );
  const result = screen.getByRole("region", { name: "Open context pack" });
  expect(document.activeElement).toBe(within(result).getByRole("heading"));
  expect(within(result).getByText("Sources selected")).toBeTruthy();
  const notes = within(result).getByRole("list", { name: "Notes" });
  const source = await within(notes).findByRole("link", {
    name: /Source note/,
  });
  expect(within(notes).getByText("Referenced context")).toBeTruthy();
  await within(notes).findByText("Note unavailable");
  expect(within(notes).getAllByRole("link")).toHaveLength(1);
  fireEvent.click(source, { ctrlKey: true });
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(source);
  expect(open).toHaveBeenCalledOnce();
  expect(screen.getByText("/n/source")).toBeTruthy();
});

it("keeps a legacy label review command out of the palette and composer", () => {
  manifest({
    id: "label-gardener",
    contributes: {
      commands: [
        {
          id: "review-now",
          title: "Review labels",
          where: ["palette", "slash"],
        },
      ],
    },
  });
  render(
    wrap(
      <>
        <PaletteCommands query="" onResult={() => {}} />
        <SlashCommands query="" onChoose={vi.fn()} />
      </>,
    ),
  );
  expect(screen.queryByText("Review labels")).toBeNull();
});

it("runs the highlighted slash command on Enter and moves with the arrows", () => {
  manifest(
    {
      id: "decision-journal",
      contributes: {
        commands: [
          { id: "record", title: "Record decision", where: ["slash"] },
        ],
      },
    },
    {
      id: "packs",
      contributes: {
        commands: [{ id: "packs", title: "Context packs", where: ["slash"] }],
      },
    },
  );
  const choose = vi.fn();
  const editor = { current: null as HTMLTextAreaElement | null };
  const dismiss = vi.fn();
  render(
    wrap(
      <>
        <textarea ref={editor} aria-label="Body" />
        <textarea aria-label="Other field" />
        <SlashCommands owner={{ editor, dismiss }} query="" onChoose={choose} />
      </>,
    ),
  );
  const body = screen.getByLabelText("Body");
  const options = screen.getAllByRole("option");
  expect(options.map((o) => o.getAttribute("aria-selected"))).toEqual([
    "true",
    "false",
  ]);
  expect(
    fireEvent.keyDown(screen.getByLabelText("Other field"), { key: "Enter" }),
  ).toBe(true);
  expect(choose).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(body, { key: "Enter", isComposing: true })).toBe(
    true,
  );
  fireEvent.keyDown(body, { key: "ArrowDown" });
  expect(
    document.getElementById(body.getAttribute("aria-activedescendant")!),
  ).toBe(options[1]);
  fireEvent.keyDown(body, { key: "Escape" });
  expect(dismiss).toHaveBeenCalledOnce();
  expect(screen.getAllByRole("option")[1].getAttribute("aria-selected")).toBe(
    "true",
  );
  const enter = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  body.dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(true);
  expect(choose).toHaveBeenCalledWith(
    expect.objectContaining({ plugin: "packs", id: "packs" }),
  );
});

it("lists a command that is both a note action and a palette command once, on the open note", async () => {
  manifest({
    id: "decision-journal",
    contributes: {
      commands: [
        {
          id: "record",
          title: "Record decision",
          where: ["palette", "slash", "note-actions"],
        },
        { id: "journal", title: "Decision journal", where: ["palette"] },
      ],
    },
  });
  const run = vi.spyOn(api, "command").mockResolvedValue({});
  const memory = memoryLocation();
  function Location() {
    const [location] = useLocation();
    return <output>{location}</output>;
  }
  render(
    wrap(
      <Router hook={memory.hook}>
        <Location />
        <PaletteCommands
          noteId="note-1"
          note={{ id: "note-1" } as Note}
          onResult={() => {}}
        />
      </Router>,
    ),
  );
  expect(
    screen.getAllByRole("button", { name: /Record decision/ }),
  ).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /Record decision/ }));
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("decision-journal", "record", {
      note_id: "note-1",
    }),
  );
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: /Decision journal/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: /Decision journal/ }));
  expect(screen.getByText("/v/decision-journal/journal")).toBeTruthy();
  expect(run).toHaveBeenCalledTimes(1);
});

it("preserves typed entries after a stale form rejection and explains safe recovery", async () => {
  vi.spyOn(api, "command").mockRejectedValue(
    new ApiError(409, "version_conflict"),
  );
  render(
    wrap(
      <CommandResult
        value={form(2, "Original reasoning")}
        origin={{
          plugin: "context-packs",
          command: "edit",
          args: { pack_id: "pack-a" },
        }}
      />,
    ),
  );
  fireEvent.change(screen.getByLabelText("Rationale"), {
    target: { value: "Keep my unsaved reasoning" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toContain(
    "Copy any text you want to keep before reopening",
  );
  expect(
    (screen.getByLabelText("Rationale") as HTMLTextAreaElement).value,
  ).toBe("Keep my unsaved reasoning");
});

it.each([true, false])(
  "only applies a pending command proposal from the originating plugin (%s)",
  async (matching) => {
    manifest({ id: "title-summary" });
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    const proposals = vi.spyOn(api, "suggestions").mockResolvedValue({
      suggestions: [
        {
          id: "proposal",
          plugin: matching ? "title-summary" : "link-enrichment",
          note_id: "source",
          note_version: 2,
          action: "set_title",
          status: "pending",
          payload: { title: "A clearer title" },
        },
      ],
    } as never);
    vi.spyOn(api, "note").mockResolvedValue({
      title: "Source note",
      version: 2,
    } as never);
    const decide = vi
      .spyOn(api, "decideSuggestion")
      .mockResolvedValue({ applied: true } as never);
    render(
      wrap(
        <CommandResult
          value={{
            type: "pill",
            label: "Use title",
            action: "accept",
            suggestion_id: "proposal",
          }}
          origin={{
            plugin: "title-summary",
            command: "summarize",
            args: { note_id: "source" },
          }}
        />,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Use title" }));
    const apply = await screen.findByRole("button", {
      name: "Apply",
    });
    expect(proposals).toHaveBeenCalledWith("note", "source");
    if (matching) {
      await waitFor(() =>
        expect((apply as HTMLButtonElement).disabled).toBe(false),
      );
      fireEvent.click(apply);
      await screen.findByText("Change applied.");
      expect(decide).toHaveBeenCalledExactlyOnceWith("proposal", "accept");
    } else {
      await screen.findByText("This proposal is no longer available.");
      expect((apply as HTMLButtonElement).disabled).toBe(true);
      expect(decide).not.toHaveBeenCalled();
    }
  },
);

it.each(["inline", "long", "stale"] as const)(
  "reviews Tidy’s %s comparison in the command result",
  async (kind) => {
    const long = kind === "long";
    const before = long ? "a".repeat(4100) : "Before cleanup";
    const after = long ? "b".repeat(4100) : "After cleanup";
    vi.spyOn(api, "suggestions").mockResolvedValue({
      suggestions: [
        {
          id: "tidy-proposal",
          plugin: "tidy",
          note_id: "source",
          note_version: 2,
          action: "replace_body",
          status: "pending",
          payload: { body: after },
        },
      ],
    } as never);
    vi.spyOn(api, "note").mockResolvedValue({
      id: "source",
      version: kind === "stale" ? 3 : 2,
      body: before,
    } as never);
    const decide = vi.spyOn(api, "decideSuggestion").mockResolvedValue({
      applied: true,
    } as never);
    const onDismiss = vi.fn();
    render(
      wrap(
        <CommandResult
          origin={{
            plugin: "tidy",
            command: "tidy",
            args: { note_id: "source" },
          }}
          onDismiss={onDismiss}
          value={{
            ui: 1,
            items: [
              long
                ? { type: "text", text: "Open Review to compare" }
                : {
                    type: "diff",
                    base_version: 2,
                    hunks: [
                      {
                        old_start: 1,
                        new_start: 1,
                        old_lines: [before],
                        new_lines: [after],
                      },
                    ],
                  },
              {
                type: "pill",
                action: "accept",
                label: "Apply changes",
                suggestion_id: "tidy-proposal",
              },
            ],
          }}
        />,
      ),
    );
    if (long) {
      const review = await screen.findByRole<HTMLButtonElement>("button", {
        name: "Review changes",
      });
      expect(
        screen.queryByRole("button", { name: "Apply changes" }),
      ).toBeNull();
      await waitFor(() => expect(review.disabled).toBe(false));
      fireEvent.click(review);
    }
    const apply = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Apply changes",
    });
    if (kind === "stale") {
      await screen.findByText("This proposal is no longer available.");
      expect(apply.disabled).toBe(true);
      expect(decide).not.toHaveBeenCalled();
      return;
    }
    await waitFor(() => {
      expect(document.querySelector(".note-diff ins")?.textContent).toContain(
        after,
      );
      expect(apply.disabled).toBe(false);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(apply);
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1));
    expect(decide).toHaveBeenCalledExactlyOnceWith("tidy-proposal", "accept");
  },
);

it("prepares a private decision from a desk snapshot only after the user asks, then waits for confirmation", async () => {
  client.setQueryDefaults(["manifest"], { refetchOnMount: false });
  manifest({
    id: "decision-journal",
    origin: "bundled",
    creates: "owner",
    contributes: {
      commands: [
        { id: "record-decision", title: "Record decision", where: ["palette"] },
      ],
    },
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const seed = {
    note_id: "snapshot-a",
    rationale: "Consider the maintenance cost.",
  };
  const prepare = {
    type: "form",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        note_id: { type: "string", default: seed.note_id },
        rationale: { type: "string", maxLength: 700 },
        private: { type: "boolean", default: true },
      },
    },
  };
  const command = vi
    .spyOn(api, "command")
    .mockResolvedValueOnce(prepare)
    .mockResolvedValueOnce(prepare)
    .mockResolvedValue({ type: "text", text: "Saved" });
  render(wrap(<SnapshotDecision seed={seed} />));
  const open = screen.getByRole("button", { name: "Record decision" });
  expect(command).not.toHaveBeenCalled();
  fireEvent.click(open);
  expect(await screen.findByDisplayValue(seed.rationale)).toBeTruthy();
  expect(command).toHaveBeenCalledExactlyOnceWith(
    "decision-journal",
    "record-decision",
    { note_id: seed.note_id },
  );
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(command).toHaveBeenCalledTimes(1);
  fireEvent.click(open);
  fireEvent.change(await screen.findByDisplayValue(seed.rationale), {
    target: { value: "Edited by owner" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save decision" }));
  await waitFor(() => expect(command).toHaveBeenCalledTimes(3));
  expect(command.mock.calls[2].slice(0, 3)).toEqual([
    "decision-journal",
    "record-decision",
    expect.objectContaining({
      note_id: seed.note_id,
      rationale: "Edited by owner",
      private: true,
    }),
  ]);
});

it("applies only the selected tidy hunks against the reviewed version", async () => {
  const before = "old one\nkeep\nold two",
    after = "new one\nkeep\nnew two";
  vi.spyOn(api, "suggestions").mockResolvedValue({
    suggestions: [
      {
        id: "partial",
        plugin: "tidy",
        note_id: "source",
        note_version: 4,
        action: "replace_body",
        status: "pending",
        payload: { body: after },
      },
    ],
  } as never);
  vi.spyOn(api, "note").mockResolvedValue({
    id: "source",
    body: before,
    version: 4,
  } as never);
  const decide = vi
    .spyOn(api, "decideSuggestion")
    .mockResolvedValue({ applied: true } as never);
  render(
    wrap(
      <CommandProposal
        id="partial"
        plugin="tidy"
        noteId="source"
        inline
        onApplied={() => {}}
      />,
    ),
  );
  const review = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Review changes",
  });
  await waitFor(() => expect(review.disabled).toBe(false));
  fireEvent.click(review);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Change 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
  await waitFor(() =>
    expect(decide).toHaveBeenCalledWith(
      "partial",
      "accept",
      "new one\nkeep\nold two",
      4,
    ),
  );
});

it("keeps oversized decision drafts intact and lets the owner skip assistance", async () => {
  client.setQueryDefaults(["manifest"], { refetchOnMount: false });
  manifest(
    {
      id: "decision-journal",
      version: "1.1.0",
      origin: "bundled",
      creates: "owner",
    },
    { id: "note-assist", version: "1.0.0", origin: "bundled" },
  );
  const assist = vi.spyOn(api, "request");
  const command = vi
    .spyOn(api, "command")
    .mockResolvedValue({ type: "text", text: "No decisions" });
  render(wrap(<DecisionManager />));
  const field = screen.getByLabelText(
    "What did you decide?",
  ) as HTMLInputElement;
  const manual = screen.getByRole("button", {
    name: "Write manually",
  }) as HTMLButtonElement;
  fireEvent.change(field, { target: { value: "   " } });
  expect(manual.disabled).toBe(true);
  fireEvent.change(field, { target: { value: "💡".repeat(501) } });
  expect(field.value).toBe("💡".repeat(501));
  expect(manual.disabled).toBe(true);
  fireEvent.change(field, { target: { value: "💡".repeat(500) } });
  expect(manual.disabled).toBe(false);
  fireEvent.click(manual);
  await waitFor(() =>
    expect(command).toHaveBeenCalledWith(
      "decision-journal",
      "record-decision",
      {},
    ),
  );
  expect(assist).not.toHaveBeenCalled();
});

it("walks decision pages one at a time and clears the cursor with all active filters", async () => {
  client.setQueryDefaults(["manifest"], { refetchOnMount: false });
  manifest({
    id: "decision-journal",
    version: "1.1.0",
    origin: "bundled",
    creates: "owner",
  });
  const command = vi
    .spyOn(api, "command")
    .mockImplementation(async (_plugin, _action, args) => {
      const page = Number(args?.cursor ?? 1);
      return [
        { type: "notes", items: [{ id: "decision-" + page, reason: "Open" }] },
        {
          type: "command",
          id: "journal",
          title: "More decisions",
          args: { cursor: String(page + 1) },
        },
      ];
    });
  vi.spyOn(api, "note").mockImplementation(
    async (id) => ({ id, title: "Review " + id }) as never,
  );
  render(wrap(<DecisionManager />));
  await screen.findByText("Review decision-1");
  const search = screen.getByLabelText("Search decisions") as HTMLInputElement;
  fireEvent.change(search, { target: { value: "project" } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  await screen.findByText("Review decision-1");
  fireEvent.change(search, { target: { value: "budget" } });
  expect(screen.getByText("Showing results for “project”")).toBeTruthy();
  for (const n of [2, 3]) {
    fireEvent.click(screen.getByRole("button", { name: "More decisions" }));
    await screen.findByText("Review decision-" + n);
  }
  fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
  await screen.findByText("Review decision-2");
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  await screen.findByText("Review decision-1");
  expect(search.value).toBe("");
  expect(command.mock.calls.at(-1)?.[2]).toEqual({ manager: true });
});

it("says when decision actions could not load and brings them back on retry", async () => {
  manifest({ id: "decision-journal" });
  client.setQueryDefaults(["manifest"], { refetchOnMount: false });
  const { key, note } = decisionFixture("decision-a");
  client.removeQueries({ queryKey: key });
  vi.spyOn(api, "command")
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce(decisionPanel(note.id, "Reviewed"));
  render(wrap(<DecisionNoteActions note={note} editing={false} />));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Could not load decision actions.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByRole("button", { name: "Review history" }),
  ).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("confirms before dropping an edited decision and starts clean after saving one", async () => {
  client.setQueryDefaults(["manifest"], { refetchOnMount: false });
  manifest({
    id: "decision-journal",
    version: "1.1.0",
    origin: "bundled",
    creates: "owner",
  });
  decisionFixture("saved");
  vi.spyOn(api, "note").mockResolvedValue({ id: "saved" } as never);
  const command = vi
    .spyOn(api, "command")
    .mockImplementation(async (_plugin, action, args) =>
      action === "journal"
        ? { type: "text", text: "No decisions yet." }
        : args?.decision
          ? { type: "notes", ids: ["saved"] }
          : {
              type: "form",
              schema: {
                type: "object",
                required: ["decision"],
                properties: { decision: { type: "string", maxLength: 1600 } },
              },
            },
    );
  render(wrap(<DecisionManager />));
  const wording = () => screen.getByLabelText("What did you decide?");
  fireEvent.change(wording(), { target: { value: "Keep one backup" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("button", { name: "Back to wording" });
  await waitFor(() => expect(wording().tagName).toBe("TEXTAREA"));
  // Nothing was edited yet, so going back needs no question.
  fireEvent.click(screen.getByRole("button", { name: "Back to wording" }));
  await waitFor(() => {
    expect(wording().tagName).toBe("INPUT");
    expect(document.activeElement).toBe(wording());
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(wording().tagName).toBe("TEXTAREA"));
  fireEvent.change(wording(), { target: { value: "Keep two backups" } });
  fireEvent.click(screen.getByRole("button", { name: "Back to wording" }));
  fireEvent.click(
    within(
      await screen.findByRole("dialog", { name: "Discard your edits?" }),
    ).getByRole("button", { name: "Cancel" }),
  );
  expect((wording() as HTMLTextAreaElement).value).toBe("Keep two backups");
  fireEvent.click(screen.getByRole("button", { name: "Save decision" }));
  const another = await screen.findByRole("button", {
    name: "Record another decision",
  });
  expect(screen.queryByRole("button", { name: "Back to wording" })).toBeNull();
  fireEvent.click(another);
  await waitFor(() => expect((wording() as HTMLInputElement).value).toBe(""));
  expect(
    command.mock.calls.filter(([, , args]) => args?.decision),
  ).toHaveLength(1);
});

const journalPlugin = {
  id: "decision-journal",
  version: "1.1.0",
  origin: "bundled",
  creates: "owner",
} as const;
function decisions(path: string, noteId?: string) {
  client.setQueryDefaults(["manifest"], { refetchOnMount: false });
  manifest(journalPlugin);
  const [pathname, search = ""] = path.split("?");
  const memory = memoryLocation({
    path: pathname,
    searchPath: search,
    record: true,
  });
  const view = render(
    wrap(
      <Router hook={memory.hook} searchHook={memory.searchHook}>
        <ToastProvider>
          <DecisionManager noteId={noteId} />
        </ToastProvider>
      </Router>,
    ),
  );
  return { ...view, memory };
}
const listed = (id: string, next?: string) => [
  { type: "notes", items: [{ id, reason: "Open" }] },
  ...(next
    ? [
        {
          type: "command",
          id: "journal",
          title: "More decisions",
          args: { cursor: next },
        },
      ]
    : []),
];

it("names a decision only once its note is known and keeps a link when it can't be read", async () => {
  let fail!: (error: Error) => void;
  vi.spyOn(api, "command").mockResolvedValue(listed("one"));
  vi.spyOn(api, "note").mockReturnValue(
    new Promise((_, reject) => {
      fail = reject;
    }) as never,
  );
  decisions("/decisions");
  const link = await screen.findByRole("link", { name: /Loading note/ });
  expect(screen.queryByText("Untitled note")).toBeNull();
  await act(async () => fail(new Error("Gone")));
  await waitFor(() =>
    expect(link.textContent).toBe("Note unavailable Open for follow-up"),
  );
  expect(link.getAttribute("href")).toBe("/decisions/one");
});

it("keeps the decision filters in the address and reads them back", async () => {
  const command = vi
    .spyOn(api, "command")
    .mockResolvedValue({ type: "text", text: "No decisions" });
  const first = decisions("/decisions?due=1");
  fireEvent.change(screen.getByLabelText("Search decisions"), {
    target: { value: " budget & plan " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  fireEvent.change(screen.getByLabelText("Status"), {
    target: { value: "closed" },
  });
  const address = first.memory.history.at(-1)!;
  expect(first.memory.history).toHaveLength(1);
  const wanted = {
    manager: true,
    query: "budget & plan",
    status: "closed",
    due: true,
  };
  await waitFor(() => expect(command.mock.calls.at(-1)?.[2]).toEqual(wanted));
  first.unmount();
  client.clear();
  command.mockClear();
  decisions(address);
  await waitFor(() => expect(command.mock.calls.at(-1)?.[2]).toEqual(wanted));
  expect(
    screen.getByLabelText<HTMLInputElement>("Search decisions").value,
  ).toBe("budget & plan");
  expect(screen.getByLabelText<HTMLSelectElement>("Status").value).toBe(
    "closed",
  );
});

it("keeps the page of decisions and the focus while the next one loads", async () => {
  let finish!: (value: unknown) => void;
  vi.spyOn(api, "command").mockImplementation(async (_plugin, _action, args) =>
    args?.cursor
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : listed("one", "2"),
  );
  vi.spyOn(api, "note").mockImplementation(
    async (id) => ({ id, title: "Review " + id }) as never,
  );
  decisions("/decisions");
  await screen.findByText("Review one");
  const more = screen.getByRole("button", { name: "More decisions" });
  more.focus();
  fireEvent.click(more);
  const list = screen.getByText("Review one").closest("ul")!;
  await waitFor(() => expect(list.getAttribute("aria-busy")).toBe("true"));
  expect(document.activeElement).toBe(more);
  expect(screen.queryByText("Running…")).toBeNull();
  await act(async () => finish(listed("two")));
  await screen.findByText("Review two");
  expect(list.getAttribute("aria-busy")).toBe("false");
  // The last page has no next button, so the list takes the focus.
  expect(document.activeElement).toBe(list);
});

it("only asks to reconnect when decisions are opened offline", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const command = vi.spyOn(api, "command");
  decisions("/decisions");
  expect(
    screen.getByText("Reconnect to save or run decision actions."),
  ).toBeTruthy();
  expect(screen.queryByText("Running…")).toBeNull();
  expect(command).not.toHaveBeenCalled();
});

it("says that a decision could not be read, then offers Undo after moving it to trash", async () => {
  decisionFixture("one");
  vi.spyOn(api, "command").mockResolvedValue([
    { type: "text", text: "Open" },
    { type: "notes", ids: ["one"] },
  ]);
  vi.spyOn(api, "note")
    .mockRejectedValueOnce(new Error("Not reachable"))
    .mockResolvedValue({ id: "one", title: "Backups", body: "" } as never);
  const flags = vi.spyOn(api, "flags").mockResolvedValue({} as never);
  const { memory } = decisions("/decisions/one", "one");
  expect(screen.getByText("Loading note…")).toBeTruthy();
  expect((await screen.findByRole("alert")).textContent).toBe("Not reachable");
  expect(screen.queryByText("Open")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("button", { name: "Record outcome" });
  fireEvent.click(
    screen.getByRole("button", { name: "Move decision to trash" }),
  );
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Move decision to trash",
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  expect(memory.history.at(-1)).toBe("/v/decision-journal/journal");
  expect(flags.mock.calls).toEqual([
    ["one", { trashed: true }],
    ["one", { trashed: false }],
  ]);
});

it("shows when an outcome was recorded on the reader's own clock", () => {
  const zone = process.env.TZ;
  process.env.TZ = "Europe/Rome";
  try {
    expect(decisionStatus("Closed · 21 October 2026, 14:32 UTC")).toMatch(
      /Oct 21, 2026, 4:32\sPM$/,
    );
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

it("keeps a link to a referenced note unless the server says it is gone", async () => {
  const { NoteReference } = await import("../src/features/Vocabulary");
  vi.spyOn(api, "note").mockImplementation(async (id) => {
    throw new ApiError(id === "gone" ? 404 : 503, "request_failed");
  });
  render(
    wrap(
      <>
        <NoteReference id="busy" />
        <NoteReference id="gone" />
      </>,
    ),
  );
  await screen.findByText("Note unavailable");
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual(["/n/busy"]);
});
