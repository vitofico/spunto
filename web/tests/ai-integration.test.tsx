import { fixtureStatus } from "./fixtures/status";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import { AISettings, AIRouting } from "../src/features/AISettings";
import { StatusPage } from "../src/features/Settings";
import { NotePanel } from "../src/features/NotePluginPanel";
import CommandResult from "../src/features/CommandResult";
import AskConversation from "../src/features/AskConversation";
import Search from "../src/pages/Search";
import type { AIStatus, Note, Plugin, SearchPage } from "../src/lib/types";
let client: QueryClient;
const note: Note = {
  id: "0199c426-0800-7000-8000-000000000001",
  body: "Coffee in Rome",
  title: "Coffee",
  version: 1,
  change_seq: 1,
  created_at: "2026-10-14T09:00:00Z",
  updated_at: "2026-10-14T09:00:00Z",
  private: false,
  machine: false,
  updated_via_agent: false,
  archived: false,
  trashed: false,
  pinned: false,
  source: { kind: "web", ref: null },
  origin: "owner",
  conflict_of: null,
  open_tasks: 0,
  labels: [],
  suggestions: [],
  annotations: [],
};
const ai: AIStatus = {
  capabilities: ["ai.chat", "ai.embed"],
  profiles: [
    {
      name: "local",
      provider: "openai",
      base_url: "http://localhost:11434/v1",
      embed_model: "embeddinggemma",
      leaves_network: { embed: false },
    },
    {
      name: "cloud",
      provider: "anthropic",
      base_url: "https://api.anthropic.com",
      chat_model: "fixture-chat",
      leaves_network: { chat: true },
    },
  ],
  bindings: { chat: "cloud", embed: "local" },
  health: [],
  indexing: {
    available: true,
    enabled: true,
    chunks: 4,
    routes: [
      {
        profile: "local",
        active_key: "old",
        target_key: "new",
        indexed: 2,
        total: 5,
      },
    ],
  },
};
const ask: Plugin = {
  id: "ask",
  name: "Ask your notes",
  version: "1",
  description: "Ask",
  category: "recall",
  kind: "server",
  permissions: ["notes.read", "notes.create", "ai.chat", "ai.embed"],
  creates: "machine",
  position: 0,
  switch: "on",
  state: "enabled",
  contributes: {
    commands: [
      { id: "ask", title: "Ask your notes", where: ["palette"] },
      { id: "save-answer", title: "Save as note", where: [] },
    ],
  },
};
const allocatedAsk = {
  ui: 1,
  items: [
    {
      type: "command",
      id: "ask",
      title: "Ask a follow-up",
      args: { conversation_id: "ai-conversation", after_turn: 0 },
    },
  ],
};
function wrap(child: React.ReactNode) {
  return render(
    <QueryClientProvider client={client}>{child}</QueryClientProvider>,
  );
}
function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  vi.spyOn(api, "manifest").mockResolvedValue({
    ui: 1,
    plugins_rev: 1,
    plugins: [],
  });
  vi.spyOn(api, "ai").mockResolvedValue(ai);
  vi.spyOn(api, "labels").mockResolvedValue({ labels: [], total: 0 });
  vi.spyOn(api, "search").mockResolvedValue({
    hits: [],
    semantic: "off",
    next_cursor: null,
  });
  vi.spyOn(api, "note").mockResolvedValue(note);
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});
it("shows environment-owned profiles, checks providers, and queues index work", async () => {
  const check = vi.spyOn(api, "checkAI").mockResolvedValue({
    health: [
      { capability: "embed", profile: "local", ok: true, dimension: 768 },
    ],
  });
  const reindex = vi
    .spyOn(api, "reindexAI")
    .mockResolvedValue({ indexing: ai.indexing! });
  wrap(<AISettings />);
  expect(
    await screen.findByText("embeddinggemma", { exact: false }),
  ).toBeTruthy();
  expect(screen.getByText("fixture-chat", { exact: false })).toBeTruthy();
  expect(
    screen.getByText("local: 2 of 5 notes indexed.", { exact: false }),
  ).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check providers" }));
  expect(
    await screen.findByText("768 dimensions", { exact: false }),
  ).toBeTruthy();
  expect(check).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Reindex notes" }));
  expect(await screen.findByText("Index work queued.")).toBeTruthy();
  expect(reindex).toHaveBeenCalledOnce();
});
it("routes only declared capabilities and restores defaults with an empty map", async () => {
  const save = vi.spyOn(api, "saveAIRoute").mockResolvedValue({});
  wrap(<AIRouting plugin={{ ...ask, ai_route: { chat: "cloud" } }} />);
  const chat = await screen.findByRole("combobox", { name: "Chat profile" });
  expect(screen.queryByRole("combobox", { name: "Vision profile" })).toBeNull();
  fireEvent.change(chat, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save AI routes" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith("ask", {}));
});
// Search marks the matched word, which splits the paragraph's text.
const body = (text: string) => (_content: string, element: Element | null) =>
  !!element?.classList.contains("note-body") &&
  element.textContent?.trim() === text;
it("requests only keyword results when the manifest has no search source", async () => {
  window.history.replaceState(null, "", "/search?q=coffee");
  wrap(<Search />);
  await waitFor(() => expect(api.manifest).toHaveBeenCalled());
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(
    vi.mocked(api.search).mock.calls.map(([, filters]) => filters?.mode),
  ).toEqual(["keyword"]);
});
it("keeps temporary search terms out of the address and page title", async () => {
  wrap(<Search />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Temporary search" }));
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "woodland hygrometer" },
  });
  await waitFor(() =>
    expect(api.search).toHaveBeenCalledWith(
      "woodland hygrometer",
      expect.anything(),
      expect.anything(),
    ),
  );
  expect(location.search).not.toContain("woodland");
  expect(document.title).not.toContain("woodland");
  fireEvent.click(screen.getByRole("checkbox", { name: "Temporary search" }));
  expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
});
it("shows keyword hits while hybrid is pending and then swaps one list", async () => {
  window.history.replaceState(null, "", "/search?q=coffee");
  vi.mocked(api.manifest).mockResolvedValue({
    ui: 1,
    plugins_rev: 2,
    plugins: [
      {
        ...ask,
        id: "other-search",
        contributes: { search_source: { route: "search" } },
      },
    ],
  });
  const blended = pending<SearchPage>();
  vi.mocked(api.search).mockImplementation((_q, filters) =>
    filters?.mode === "hybrid"
      ? blended.promise
      : Promise.resolve({ hits: [note], semantic: "off", next_cursor: null }),
  );
  wrap(<Search />);
  expect(await screen.findByText(body("in Rome"))).toBeTruthy();
  expect(document.querySelector("mark[data-match]")?.textContent).toBe(
    "Coffee",
  );
  await waitFor(() =>
    expect(api.search).toHaveBeenCalledWith(
      "coffee",
      expect.objectContaining({ mode: "hybrid" }),
      expect.any(AbortSignal),
    ),
  );
  blended.resolve({
    hits: [
      {
        ...note,
        id: "meaning-note",
        body: "A caffè in Milan",
        match: "meaning",
      },
    ],
    semantic: "on",
    next_cursor: null,
  });
  expect(await screen.findByText("A caffè in Milan")).toBeTruthy();
  expect(screen.queryByText(body("in Rome"))).toBeNull();
  expect(screen.getByText("≈ similar meaning")).toBeTruthy();
});
it("keeps keyword search when semantic service is unavailable", async () => {
  vi.mocked(api.manifest).mockResolvedValue({
    ui: 1,
    plugins_rev: 2,
    plugins: [
      {
        ...ask,
        id: "other-search",
        contributes: { search_source: { route: "search" } },
      },
    ],
  });
  window.history.replaceState(null, "", "/search?q=coffee");
  vi.mocked(api.search).mockImplementation((_q, filters) =>
    Promise.resolve({
      hits: [note],
      semantic: filters?.mode === "hybrid" ? "unavailable" : "off",
      next_cursor: null,
    }),
  );
  wrap(<Search />);
  expect(
    await screen.findByText(
      "Similar meaning is unavailable. Showing keyword matches.",
    ),
  ).toBeTruthy();
  expect(screen.getByText(body("in Rome"))).toBeTruthy();
});
it("loads live related output through the core panel endpoint", async () => {
  const related: Plugin = {
    ...ask,
    id: "related",
    name: "Related",
    permissions: ["ai.embed", "mcp"],
    contributes: {
      panel: { mode: "live", route: "notes/{id}", title: "Related" },
    },
  };
  vi.mocked(api.manifest).mockResolvedValue({
    ui: 1,
    plugins_rev: 1,
    plugins: [related],
  });
  const panel = vi.spyOn(api, "pluginPanel").mockResolvedValue({
    ui: 1,
    items: [{ type: "notes", ids: ["neighbor"] }],
  });
  wrap(<NotePanel note={note} />);
  expect(await screen.findByText("Related · 1 item")).toBeTruthy();
  expect(panel).toHaveBeenCalledWith(
    "related",
    note.id,
    expect.any(AbortSignal),
  );
});
it("runs Ask forms and saves via the plugin action, preserving server provenance", async () => {
  vi.mocked(api.manifest).mockResolvedValue({
    ui: 1,
    plugins_rev: 1,
    plugins: [ask],
  });
  const create = vi.spyOn(api, "createNote");
  const command = vi
    .spyOn(api, "command")
    .mockImplementation(async (_plugin, id, args) => {
      if (id === "save-answer") return { type: "notes", ids: ["saved-answer"] };
      if (id === "clear-conversation")
        return { type: "text", text: "Conversation cleared" };
      if (args?.start === true) return allocatedAsk;
      if (!args?.question)
        return {
          type: "form",
          schema: {
            type: "object",
            required: ["question"],
            properties: {
              question: {
                type: "string",
                title: "Question",
                minLength: 1,
                maxLength: 500,
              },
            },
          },
        };
      return {
        ui: 1,
        items: [
          {
            type: "markdown",
            text: "Coffee answer",
            html: "<p>Coffee answer</p>",
          },
          { type: "notes", ids: [note.id] },
          {
            type: "command",
            id: "ask",
            title: "Ask a follow-up",
            args: { conversation_id: "ai-conversation", after_turn: 1 },
          },
          {
            type: "command",
            id: "save-answer",
            title: "Save as note",
            args: { answer_id: "receipt" },
          },
        ],
      };
    });
  wrap(
    <CommandResult
      origin={{ plugin: "ask", command: "ask" }}
      value={{
        type: "form",
        schema: {
          type: "object",
          required: ["question"],
          properties: { question: { type: "string", title: "Question" } },
        },
      }}
    />,
  );
  fireEvent.change(await screen.findByLabelText("Question"), {
    target: { value: "Where is coffee?" },
  });
  // The form submits with the command's own title, not a generic "Run".
  fireEvent.click(screen.getByRole("button", { name: "Ask your notes" }));
  expect(await screen.findByText("Coffee answer")).toBeTruthy();
  expect(command.mock.calls.slice(0, 2)).toEqual([
    ["ask", "ask", { start: true }],
    [
      "ask",
      "ask",
      {
        conversation_id: "ai-conversation",
        after_turn: 0,
        question: "Where is coffee?",
      },
    ],
  ]);
  expect(screen.getAllByRole("button", { name: "Save as note" })).toHaveLength(
    1,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save as note" }));
  await waitFor(() =>
    expect(command).toHaveBeenCalledWith("ask", "save-answer", {
      answer_id: "receipt",
    }),
  );
  expect(
    await screen.findByRole("button", { name: "Saved as note" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Open note" }).getAttribute("href"),
  ).toBe("/n/saved-answer");
  expect(screen.getByText("Coffee answer")).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
});

it("reports enabled AI on server status rather than the M3 off placeholder", async () => {
  vi.spyOn(api, "status").mockResolvedValue({
    ...fixtureStatus,
    backend: "postgres",
    backup: { ...fixtureStatus.backup, incomplete: 2 },
    ai: {
      enabled: true,
      capabilities: ["ai.chat", "ai.embed"],
      health: [
        { profile: "local", capability: "embed", ok: true, dimension: 768 },
      ],
      indexing: ai.indexing,
      stats: [],
    },
  });
  wrap(<StatusPage />);
  expect(await screen.findByText("Chat · Embeddings")).toBeTruthy();
  expect(screen.getByText(/PostgreSQL/)).toBeTruthy();
  expect(screen.getByText("Incomplete backups: 2")).toBeTruthy();
  expect(screen.getByText("4 embedding chunks · Indexing on")).toBeTruthy();
  expect(screen.queryByText("Off.")).toBeNull();
});

it("shows readable ages on server status, and keeps the page when a refresh fails", async () => {
  const status = vi.spyOn(api, "status").mockResolvedValue({
    ...fixtureStatus,
    backup: {
      ...fixtureStatus.backup,
      last_at: "2026-10-14T08:30:00Z",
      age_hours: 0.2,
    },
    job_progress: [
      {
        plugin_id: "tasks",
        runnable_count: 1,
        scheduled_count: 0,
        running_count: 0,
        dead_count: 0,
        oldest_runnable_age_seconds: 259200,
        last_success_at: null,
        next_retry_at: null,
      },
    ],
  } as unknown as Awaited<ReturnType<typeof api.status>>);
  wrap(<StatusPage />);
  expect(await screen.findByText(/Last backup .* 12 minutes ago/)).toBeTruthy();
  expect(screen.getByText("Oldest ready job has waited 3 days.")).toBeTruthy();
  let fail!: () => void;
  status.mockReturnValue(
    new Promise((_, reject) => {
      fail = () => reject(new Error("Server away"));
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
  const busy = await screen.findByRole("button", { name: "Refreshing…" });
  expect(busy.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(busy);
  expect(status).toHaveBeenCalledTimes(2);
  await act(async () => fail());
  expect(await screen.findByText("Server away")).toBeTruthy();
  expect(screen.getByText(/12 minutes ago/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Refresh status" })).toBeTruthy();
});

it("says why background jobs failed and lets the owner retry them", async () => {
  const jobs = (plugin_id: string) => ({
    plugin_id,
    runnable_count: 0,
    scheduled_count: 0,
    running_count: 0,
    dead_count: 2,
    oldest_runnable_at: null,
    oldest_runnable_age_seconds: null,
    last_success_at: null,
    next_retry_at: null,
    last_error: "ai_output_truncated",
  });
  const status = vi.spyOn(api, "status").mockResolvedValue({
    ...fixtureStatus,
    plugins: [
      {
        id: "tasks",
        switch: "on",
        state: "failed",
        last_run_at: null,
        last_error: "plugin_circuit_open",
      },
    ],
    job_progress: [jobs("core"), jobs("tasks")],
  });
  const retry = vi
    .spyOn(api, "retryJobs")
    .mockRejectedValueOnce(new Error("Server away"))
    .mockResolvedValue({ queued: 2 });
  wrap(<StatusPage />);
  expect(
    await screen.findAllByText("Latest failure: ai_output_truncated"),
  ).toHaveLength(2);
  // The failed plugin starts its jobs again from its own page.
  const button = screen.getByRole("button", { name: "Retry failed jobs" });
  fireEvent.click(button);
  expect(await screen.findByText("Server away")).toBeTruthy();
  expect(status).toHaveBeenCalledTimes(1);
  fireEvent.click(button);
  await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
  expect(retry.mock.calls.map(([id]) => id)).toEqual(["core", "core"]);
  expect(screen.queryByText("Server away")).toBeNull();
});

it("counts note references and hides an empty wrapped live panel", async () => {
  const related: Plugin = {
    ...ask,
    id: "related",
    name: "Related",
    permissions: ["ai.embed"],
    contributes: { panel: { mode: "live", title: "Related" } },
  };
  vi.mocked(api.manifest).mockResolvedValue({
    ui: 1,
    plugins_rev: 1,
    plugins: [related],
  });
  const panel = vi.spyOn(api, "pluginPanel").mockResolvedValue({
    ui: 1,
    items: [{ type: "notes", ids: ["one", "two"] }],
  });
  wrap(<NotePanel note={note} />);
  expect(await screen.findByText("Related · 2 items")).toBeTruthy();
  panel.mockResolvedValue({ ui: 1, items: [] });
  await client.invalidateQueries({ queryKey: ["plugin-panel"] });
  await waitFor(() =>
    expect(screen.queryByText("Related · 2 items")).toBeNull(),
  );
  expect(document.querySelector("summary")).toBeNull();
});

it("does not query AI live panels for private or machine-written notes", async () => {
  const related: Plugin = {
    ...ask,
    id: "related",
    name: "Related",
    permissions: ["ai.embed"],
    contributes: { panel: { mode: "live", title: "Related" } },
  };
  vi.mocked(api.manifest).mockResolvedValue({
    ui: 1,
    plugins_rev: 1,
    plugins: [related],
  });
  const panel = vi.spyOn(api, "pluginPanel");
  client.setQueryData(["plugin-panel", "related", note.id, note.version], {
    ui: 1,
    items: [{ type: "notes", ids: ["cached-neighbor"] }],
  });
  wrap(
    <>
      <NotePanel note={{ ...note, private: true }} />
      <NotePanel note={{ ...note, id: "machine-note", machine: true }} />
    </>,
  );
  await waitFor(() => expect(client.getQueryData(["manifest"])).toBeTruthy());
  expect(panel).not.toHaveBeenCalled();
  expect(document.querySelector("summary")).toBeNull();
});

it("shows the monthly allowance and which AI actions wait for its renewal", async () => {
  vi.mocked(api.ai).mockResolvedValue({
    ...ai,
    quota: {
      period: "2026-10",
      resets_at: "2026-11-01T00:00:00Z",
      actions: [
        { action: "labels", used: 100, limit: 100 },
        { action: "ask", used: 3, limit: 20 },
        { action: "vision", used: 0, limit: 0 },
        { action: "embed", used: 40, limit: null },
      ],
      resources: [
        {
          resource: "ask_daily",
          used: 2,
          limit: 5,
          resets_at: "2026-10-20T00:00:00Z",
        },
        {
          resource: "transcription_seconds_monthly",
          used: 90,
          limit: 3600,
          resets_at: "2026-11-01T00:00:00Z",
        },
      ],
    },
  });
  wrap(<AISettings />);
  expect(await screen.findByText("Monthly allowance")).toBeTruthy();
  expect(
    screen.getByText(
      /^Auto-labelling paused until .*1.*\. Notes and search keep working\.$/,
    ),
  ).toBeTruthy();
  expect(screen.getByText("3 of 20")).toBeTruthy();
  expect(screen.getByText("40 used")).toBeTruthy();
  expect(screen.getByText("Not included in your plan")).toBeTruthy();
  expect(screen.getByText(/^2 of 5, renews at \d/)).toBeTruthy();
  expect(screen.getByText("2 of 60 min")).toBeTruthy();
});

it("shows the server's pause reason when Ask has used its allowance", async () => {
  vi.mocked(api.manifest).mockResolvedValue({
    ui: 1,
    plugins_rev: 1,
    plugins: [
      {
        ...ask,
        contributes: {
          ...ask.contributes,
          commands: [
            ...(ask.contributes?.commands ?? []),
            {
              id: "clear-conversation",
              title: "Clear conversation",
              where: [],
            },
          ],
        },
      },
    ],
  });
  const detail =
    "Ask has used this month's allowance (20) and resumes on 1 November. Notes and search keep working.";
  const create = vi.spyOn(api, "createNote");
  const command = vi.spyOn(api, "command").mockResolvedValue(allocatedAsk);
  const request = vi
    .spyOn(api, "request")
    .mockRejectedValue(
      new ApiError(429, "ai_quota_exhausted", undefined, detail, 3600),
    );
  wrap(<AskConversation value={undefined} />);
  await waitFor(() => expect(client.getQueryData(["manifest"])).toBeTruthy());
  fireEvent.change(screen.getByLabelText("Your message"), {
    target: { value: "Where is coffee?" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText(detail)).toBeTruthy();
  expect(command).toHaveBeenCalledWith("ask", "ask", { start: true });
  expect(request).toHaveBeenCalledWith(
    "/api/v1/plugins/ask/commands/ask",
    expect.objectContaining({
      body: {
        conversation_id: "ai-conversation",
        after_turn: 0,
        question: "Where is coffee?",
      },
    }),
  );
  expect(create).not.toHaveBeenCalled();
});

it("shows a bounded excerpt around a deep match without repeating keyword metadata", async () => {
  window.history.replaceState(null, "", "/search?q=needle");
  const longBody =
    "Opening ".repeat(100) + "needle in a long note " + "Closing ".repeat(100);
  vi.mocked(api.search).mockResolvedValue({
    hits: [{ ...note, body: longBody }],
    semantic: "off",
    next_cursor: null,
  });
  wrap(<Search />);
  await screen.findByText("1 note found");
  const excerpt = document.querySelector(".note-body")!;
  expect(excerpt.textContent).toContain("needle in a long note");
  expect(excerpt.textContent!.length).toBeLessThanOrEqual(242);
  expect(excerpt.querySelector("mark")?.textContent).toBe("needle");
  expect(screen.queryByText("Search terms match")).toBeNull();
  expect(screen.queryByText(/similar meaning/i)).toBeNull();
});

it("highlights the title once and identifies meaning-only hits", async () => {
  window.history.replaceState(null, "", "/search?q=needle");
  vi.mocked(api.search).mockResolvedValue({
    hits: [
      {
        ...note,
        id: "keyword",
        title: "Needle plans",
        body: "# Needle plans\nFind the supplies.",
        match: "keyword",
      },
      {
        ...note,
        id: "meaning",
        title: "Sewing kit",
        body: "Sewing kit\nLook in the tall cabinet.",
        match: "meaning",
      },
    ],
    semantic: "on",
    next_cursor: null,
  });
  wrap(<Search />);
  expect(await screen.findByText("2 notes found")).toBeTruthy();
  const title = screen.getByRole("link", { name: "Needle plans" });
  expect(title.querySelector("mark")?.textContent).toBe("Needle");
  expect(
    title.closest("article")?.querySelector(".search-excerpt")?.textContent,
  ).toBe("Find the supplies.");
  expect(screen.getAllByText(/similar meaning/i)).toHaveLength(1);
  expect(screen.getByText(/similar meaning/i).closest("article")).toBe(
    screen.getByRole("link", { name: "Sewing kit" }).closest("article"),
  );
});

it("retains saved checklist state and original-offset toggle actions alongside search excerpts", async () => {
  window.history.replaceState(null, "", "/search?q=needle");
  const body = "Checklist needle\n- [x] 🎈 Read this";
  const offset = body.indexOf("[x]") + 1;
  const task = {
    ...note,
    id: "search-checklist",
    body,
    html: `<p>Checklist needle</p><ul><li><input type="checkbox" data-checkbox-offset="${offset}" aria-label="Toggle task" checked> 🎈 Read this</li></ul>`,
  };
  vi.mocked(api.search).mockResolvedValue({
    hits: [task],
    semantic: "off",
    next_cursor: null,
  });
  const update = vi.spyOn(api, "updateNote").mockResolvedValue({
    ...task,
    body: body.replace("[x]", "[ ]"),
    version: 2,
  });
  wrap(<Search />);
  const checkbox = await screen.findByRole("checkbox", {
    name: "🎈 Read this",
  });
  expect(
    checkbox.closest("article")?.textContent?.match(/Read this/g),
  ).toHaveLength(1);
  expect(
    checkbox.closest("article")?.textContent?.match(/Checklist needle/g),
  ).toHaveLength(1);
  expect((checkbox as HTMLInputElement).checked).toBe(true);
  expect((checkbox as HTMLInputElement).disabled).toBe(false);
  fireEvent.click(checkbox);
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(task.id, body.replace("[x]", "[ ]"), 1),
  );
  expect((checkbox as HTMLInputElement).checked).toBe(false);
  expect(document.querySelector("mark[data-match]")?.textContent).toBe(
    "needle",
  );
});

it("keeps a deep matching task highlighted and clickable at its original Unicode offset", async () => {
  window.history.replaceState(null, "", "/search?q=perche");
  const body =
    "Hiking 🥾\nTake the early train.\n" +
    Array.from({ length: 6 }, (_, i) => "- [ ] item " + i).join("\n") +
    "\n- [ ] Perché rest?";
  const html = [...body.matchAll(/\[ \]/g)]
    .map(
      ({ index }) =>
        `<li><input type="checkbox" data-checkbox-offset="${index + 1}"> task</li>`,
    )
    .join("");
  const hit = {
    ...note,
    body,
    html: "<p>Hiking 🥾\nTake the early train.</p><ul>" + html + "</ul>",
    title: "Hiking 🥾",
  };
  vi.mocked(api.search).mockResolvedValue({
    hits: [hit],
    semantic: "off",
    next_cursor: null,
  });
  const update = vi
    .spyOn(api, "updateNote")
    .mockResolvedValue({ ...hit, version: 2 });
  wrap(<Search />);
  const mark = await screen.findByText("Perché", { selector: "mark" });
  const card = mark.closest("article")!;
  expect(card.querySelector(".search-excerpt")?.textContent).toBe(
    "Take the early train.",
  );
  expect(card.querySelectorAll("mark")).toHaveLength(1);
  expect(card.querySelectorAll("input")).toHaveLength(5);
  fireEvent.click(mark);
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      hit.id,
      body.replace("[ ] Perché", "[x] Perché"),
      1,
    ),
  );
  expect(window.location.pathname).toBe("/search");
  fireEvent.click(screen.getByRole("button", { name: "Show more" }));
  expect(card.querySelectorAll("input")).toHaveLength(7);
});

it("escapes excerpt markup and reapplies highlights without duplicating marks", async () => {
  window.history.replaceState(null, "", "/search?q=needle");
  const hit = {
    ...note,
    body: '<img src=x onerror="bad()"> needle & literal text',
  };
  vi.mocked(api.search).mockResolvedValue({
    hits: [hit],
    semantic: "off",
    next_cursor: null,
  });
  const view = wrap(<Search />);
  await screen.findByText("1 note found");
  expect(document.querySelector(".note-body")?.textContent).toContain(
    '<img src=x onerror="bad()">',
  );
  expect(document.querySelector(".note-body img")).toBeNull();
  expect(document.querySelectorAll("mark[data-match]")).toHaveLength(1);
  view.rerender(
    <QueryClientProvider client={client}>
      <Search />
    </QueryClientProvider>,
  );
  expect(document.querySelectorAll("mark[data-match]")).toHaveLength(1);
  expect(document.querySelector("mark mark")).toBeNull();
});

it("offers the image model chooser only with an eligible provider", async () => {
  const update = (profiles: AIStatus["profiles"]) => {
    const next = { ...ai, profiles, can_manage: true };
    vi.mocked(api.ai).mockResolvedValue(next);
    client.setQueryData(["ai"], next);
  };
  update([]);
  wrap(<AISettings />);
  await screen.findByText("AI is off.");
  const chooser = () =>
    screen.queryByRole("button", { name: "Choose image model" });
  expect(chooser()).toBeNull();
  update(ai.profiles);
  await screen.findByRole("button", { name: "Choose image model" });
  update(ai.profiles.filter((profile) => profile.provider !== "openai"));
  await waitFor(() => expect(chooser()).toBeNull());
});

it("says how a provider check ended and announces an index only when it finishes", async () => {
  vi.spyOn(api, "checkAI").mockResolvedValue({
    health: [
      { capability: "embed", profile: "local", ok: true },
      { capability: "chat", profile: "cloud", ok: false },
    ],
  });
  const spoken = () =>
    screen.getAllByRole("status").map((region) => region.textContent);
  const indexed = (count: number) =>
    act(() => {
      client.setQueryData<AIStatus>(["ai"], {
        ...ai,
        indexing: {
          ...ai.indexing!,
          routes: [{ ...ai.indexing!.routes[0]!, indexed: count }],
        },
      });
    });
  wrap(<AISettings />);
  await screen.findByRole("progressbar");
  const before = spoken();
  for (const count of [3, 4]) {
    indexed(count);
    expect(
      await screen.findByText(`local: ${count} of 5 notes indexed.`, {
        exact: false,
      }),
    ).toBeTruthy();
    expect(spoken()).toEqual(before);
  }
  indexed(5);
  expect(await screen.findByText("Indexing finished.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Check providers" }));
  const outcome = await screen.findByText(
    "Check finished. Responding: 1. Failed: 1.",
  );
  expect(outcome.getAttribute("role")).toBe("status");
});

it("loads AI settings again in place after a failure", async () => {
  vi.mocked(api.ai).mockRejectedValueOnce(new Error("Connection lost"));
  wrap(<AISettings />);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Connection lost",
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByRole("button", { name: "Check providers" }),
  ).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows a stored AI route whose profile is gone and saves only real changes", async () => {
  vi.spyOn(api, "saveAIRoute").mockResolvedValue({});
  wrap(
    <AIRouting
      plugin={{ ...ask, ai_route: { chat: "gone", embed: "cloud" } }}
    />,
  );
  const chat = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "Chat profile",
  });
  const save = screen.getByRole<HTMLButtonElement>("button", {
    name: "Save AI routes",
  });
  expect(chat.selectedOptions[0]!.textContent).toBe("gone (not available)");
  // A profile without a model for the capability is as unusable as a missing one.
  expect(
    screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Embeddings profile",
    }).selectedOptions[0]!.textContent,
  ).toBe("cloud (not available)");
  expect(save.disabled).toBe(true);
  fireEvent.change(chat, { target: { value: "cloud" } });
  fireEvent.click(save);
  expect(await screen.findByText("AI routes saved.")).toBeTruthy();
  expect(save.disabled).toBe(true);
  fireEvent.change(chat, { target: { value: "" } });
  expect(save.disabled).toBe(false);
  await waitFor(() =>
    expect(screen.queryByText("AI routes saved.")).toBeNull(),
  );
  fireEvent.change(chat, { target: { value: "cloud" } });
  expect(save.disabled).toBe(true);
});

it("warns when the providers answered but plugins could not be refreshed", async () => {
  const check = vi.spyOn(api, "checkAI").mockResolvedValue({
    health: [{ capability: "embed", profile: "local", ok: true }],
    refresh_error: "ai_unavailable",
  });
  wrap(<AISettings />);
  const button = await screen.findByRole("button", { name: "Check providers" });
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Plugins and the search index could not be refreshed. Check the providers again.",
  );
  check.mockResolvedValue({
    health: [{ capability: "embed", profile: "local", ok: true }],
  });
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it("follows the index only where it is shown and while it can move on", async () => {
  vi.useFakeTimers();
  try {
    const load = vi.mocked(api.ai);
    const status = (change: object, indexed = 2) => ({
      ...ai,
      indexing: {
        ...ai.indexing!,
        routes: [{ ...ai.indexing!.routes[0]!, indexed }],
        ...change,
      },
    });
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    for (const change of [{ enabled: false }, { available: false }]) {
      load.mockReset().mockResolvedValue(status(change));
      wrap(<AISettings />);
      await pass(30_000);
      expect(load).toHaveBeenCalledTimes(1);
      cleanup();
      client.clear();
    }
    load.mockReset().mockResolvedValue(ai);
    wrap(<AIRouting plugin={ask} />);
    await pass(30_000);
    expect(load).toHaveBeenCalledTimes(1);
    cleanup();
    client.clear();
    // 0, 3 and 6 s while notes are added; then 6, 12, 24 and 30 s apart.
    let indexed = 0;
    load.mockReset().mockImplementation(async () => {
      indexed = Math.min(indexed + 1, 3);
      return status({}, indexed);
    });
    wrap(<AISettings />);
    await pass(9_100);
    expect(load).toHaveBeenCalledTimes(4);
    await pass(42_000);
    expect(load).toHaveBeenCalledTimes(7);
    indexed = 5;
    load.mockResolvedValue(status({}, 5));
    await pass(30_000);
    const finished = load.mock.calls.length;
    await pass(120_000);
    expect(load).toHaveBeenCalledTimes(finished);
  } finally {
    vi.useRealTimers();
  }
});
