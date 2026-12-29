import { fixtureStatus } from "./fixtures/status";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotePanel } from "../src/features/NotePluginPanel";
import {
  act,
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import { searchStorageKey } from "../src/lib/savedSearches";
import * as session from "../src/lib/query";
import { SettingsPage } from "../src/features/Settings";
import { ReviewPage } from "../src/features/Review";
import { DailySlip, EntryMeta, ReviewLine } from "../src/features/Slots";
import SuggestionLine from "../src/features/SuggestionLine";
import PluginRailViews from "../src/features/PluginRailViews";
import { ToastProvider } from "../src/components/core/Toast";
import type { Note, Plugin, Suggestion } from "../src/lib/types";
const plugin = {
  id: "tasks",
  name: "Tasks",
  version: "1.0.0",
  description: "Collect notes with checkboxes.",
  category: "organize",
  kind: "server",
  permissions: ["notes.read", "annotate"],
  position: 0,
  switch: "off",
  state: "available",
  data_count: 2,
  data_size_bytes: 200,
  contributes: {
    views: [{ id: "tasks", title: "Tasks", filter: { open_tasks: true } }],
  },
} as Plugin;
const imagePlugin: Plugin = {
  ...plugin,
  id: "image-text",
  name: "Text in images",
  category: "capture",
  description: "Make synthetic image captures searchable.",
  permissions: ["attachments.read", "ai.vision", "search.text"],
  ai_route: { vision: "vision-override" },
  ai_destinations: {
    vision: {
      profile: "vision-override",
      host: "vision.synthetic.test",
      model: "fixture-vision",
      leaves_network: false,
    },
  },
};
const visionFact =
  "Vision: fixture-vision at vision.synthetic.test · On your network";
let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.spyOn(api, "catalog").mockResolvedValue({
    plugins: [plugin],
    plugins_rev: 1,
  });
  vi.spyOn(api, "settings").mockResolvedValue({
    theme: "carta",
    plugin_order: ["tasks"],
    hidden_views: [],
    hidden_mcp_tools: [],
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});
const wrap = (child: React.ReactNode) =>
  render(<QueryClientProvider client={client}>{child}</QueryClientProvider>);
describe("plugin lifecycle controls", () => {
  it("uses the unavailable-plugin fallback for an old importer link without requesting its settings or routes", async () => {
    const settings = vi.spyOn(api, "pluginSettings");
    const route = vi.spyOn(api, "pluginRoute");
    wrap(<SettingsPage section="plugins/blinko-import" />);
    expect(
      await screen.findByRole("heading", { name: "Plugin unavailable" }),
    ).toBeTruthy();
    expect(settings).not.toHaveBeenCalled();
    expect(route).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Queue import" })).toBeNull();
  });
  it("keeps Markdown import and export in Data without the retired import flow", async () => {
    vi.mocked(api.catalog).mockResolvedValue({
      plugins: [
        {
          ...plugin,
          id: "markdown-import",
          name: "Import Markdown",
          state: "enabled",
          switch: "on",
        },
      ],
      plugins_rev: 1,
    });
    vi.spyOn(api, "status").mockResolvedValue(fixtureStatus);
    const exporting = vi
      .spyOn(api, "exportNotes")
      .mockRejectedValue(new Error("Synthetic export failure"));
    vi.spyOn(window, "fetch").mockImplementation(async () =>
      Response.json({ state: null }),
    );
    wrap(<SettingsPage section="data" />);
    expect(await screen.findByLabelText("Choose a Markdown ZIP")).toBeTruthy();
    expect(screen.queryByText(/Blinko/)).toBeNull();
    expect(document.querySelector('a[href*="blinko-import"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Export notes" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Synthetic export failure",
    );
    expect(exporting).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("link", { name: "Open Trash" }).getAttribute("href"),
    ).toBe("/trash");
  });
  it("claims nothing about Trash or Markdown import before the server has answered", async () => {
    vi.mocked(api.catalog).mockReturnValue(new Promise(() => {}));
    vi.spyOn(api, "status").mockReturnValue(new Promise(() => {}));
    const waiting = wrap(<SettingsPage section="data" />);
    expect(screen.getByText("Loading status…")).toBeTruthy();
    expect(screen.queryByText(/notes in Trash/)).toBeNull();
    expect(screen.queryByText(/import is unavailable/)).toBeNull();
    waiting.unmount();
    client.clear();
    vi.mocked(api.catalog).mockRejectedValue(new Error("No catalog"));
    vi.mocked(api.status).mockRejectedValue(new Error("No status"));
    wrap(<SettingsPage section="data" />);
    expect(await screen.findByText("No catalog")).toBeTruthy();
    expect(await screen.findByText("No status")).toBeTruthy();
    expect(screen.queryByText(/notes in Trash/)).toBeNull();
    expect(screen.queryByText(/import is unavailable/)).toBeNull();
    vi.mocked(api.catalog).mockResolvedValue({ plugins: [], plugins_rev: 1 });
    vi.mocked(api.status).mockResolvedValue({
      ...fixtureStatus,
      database: { ...fixtureStatus.database, trashed_notes: 2 },
    });
    for (const retry of screen.getAllByRole("button", { name: "Try again" }))
      fireEvent.click(retry);
    expect(await screen.findByText(/^2 notes in Trash/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Empty/ })).toBeTruthy();
    expect(await screen.findByText(/import is unavailable/)).toBeTruthy();
  });
  it("shows the configured plugin route in the catalog and permission dialog while off", async () => {
    vi.mocked(api.catalog).mockResolvedValue({
      plugins: [imagePlugin],
      plugins_rev: 1,
    });
    const ai = vi.spyOn(api, "ai").mockRejectedValue(new Error("Unavailable"));
    const enable = vi.spyOn(api, "enablePlugin").mockResolvedValue({
      ...imagePlugin,
      switch: "on",
      state: "enabled",
    });
    wrap(<SettingsPage section="plugins" />);
    expect(
      await screen.findByText(`Origin unknown · ${visionFact}`),
    ).toBeTruthy();
    const control = screen.getByRole("switch", {
      name: "Enable Text in images",
    });
    expect((control as HTMLInputElement).checked).toBe(false);
    expect((control as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText(/AI is not configured/)).toBeNull();
    expect(ai).not.toHaveBeenCalled();
    fireEvent.click(control);
    const dialog = await screen.findByRole("dialog", {
      name: "Turn on Text in images?",
    });
    expect(within(dialog).getByText(visionFact)).toBeTruthy();
    expect(enable).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn on" }));
    await waitFor(() =>
      expect(enable).toHaveBeenCalledWith(
        "image-text",
        imagePlugin.permissions,
      ),
    );
  });
  it("keeps configured destination facts in plugin details when AI status fails", async () => {
    vi.mocked(api.catalog).mockResolvedValue({
      plugins: [
        {
          ...imagePlugin,
          ai_destinations: {
            vision: {
              profile: "vision-override",
              host: null,
              model: "fixture-vision",
              leaves_network: true,
            },
          },
        },
      ],
      plugins_rev: 1,
    });
    vi.spyOn(api, "pluginSettings").mockResolvedValue({
      schema: { type: "object", properties: {} },
      values: {},
      secrets: {},
    });
    vi.spyOn(api, "ai").mockRejectedValue(
      new Error("AI status is unavailable"),
    );
    wrap(<SettingsPage section="plugins/image-text" />);
    expect(
      await screen.findByText(
        "Vision: fixture-vision at vision-override · Outside your network",
        { exact: false },
      ),
    ).toBeTruthy();
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "AI status is unavailable",
    );
    expect(screen.queryByText(/AI is not configured/)).toBeNull();
  });
  it.each(["waiting", "failed"])(
    "describes a configured destination independently of a %s plugin state",
    async (state) => {
      vi.mocked(api.catalog).mockResolvedValue({
        plugins: [{ ...imagePlugin, state, switch: "on" }],
        plugins_rev: 1,
      });
      wrap(<SettingsPage section="plugins" />);
      expect(
        await screen.findByText(visionFact, { exact: false }),
      ).toBeTruthy();
      expect(
        (
          screen.getByRole("switch", {
            name: "Enable Text in images",
          }) as HTMLInputElement
        ).checked,
      ).toBe(true);
      expect(screen.queryByText(/AI is not configured/)).toBeNull();
    },
  );
  it("names only the missing capability when other AI models are configured", async () => {
    vi.mocked(api.catalog).mockResolvedValue({
      plugins: [
        { ...imagePlugin, ai_destinations: {} },
        {
          ...plugin,
          id: "voice-memos",
          name: "Voice memos",
          permissions: ["ai.transcribe"],
          ai_destinations: {},
        },
        {
          ...plugin,
          id: "tidy",
          name: "Tidy",
          permissions: ["ai.chat"],
          ai_destinations: {
            chat: {
              profile: "chat",
              model: "fixture-chat",
              host: "chat.synthetic.test",
              leaves_network: false,
            },
          },
        },
        {
          ...plugin,
          id: "describe",
          name: "Describe",
          permissions: ["ai.chat", "ai.vision"],
          ai_destinations: {
            chat: {
              profile: "chat",
              model: "fixture-chat",
              host: "chat.synthetic.test",
              leaves_network: false,
            },
          },
        },
      ],
      plugins_rev: 1,
    });
    wrap(<SettingsPage section="plugins" />);
    expect(
      await screen.findByText("Origin unknown · Needs a vision model"),
    ).toBeTruthy();
    expect(
      screen.getByText("Origin unknown · Needs a transcription model"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Origin unknown · Chat: fixture-chat at chat.synthetic.test · On your network",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Chat: fixture-chat at chat.synthetic.test · On your network; Vision: no vision model is set up",
        { exact: false },
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/AI is off/)).toBeNull();
    fireEvent.click(
      screen.getByRole("switch", { name: "Enable Text in images" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Turn on Text in images?",
    });
    expect(within(dialog).getByText("Needs a vision model")).toBeTruthy();
  });
  it("uses neutral model requirements when a legacy catalog omits destinations", async () => {
    vi.mocked(api.catalog).mockResolvedValue({
      plugins: [{ ...plugin, permissions: ["ai.chat", "ai.embed"] }],
      plugins_rev: 1,
    });
    wrap(<SettingsPage section="plugins" />);
    expect(
      await screen.findByText(
        "Origin unknown · Needs a chat model and an embedding model",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(/not configured|no model is configured/),
    ).toBeNull();
  });
  it("keeps the catalog usable when a network plugin has no configured destination", async () => {
    const unconfigured = {
      ...plugin,
      id: "network-fixture",
      name: "Network fixture",
      category: "data",
      permissions: ["net.out:<configured>"],
      network_destinations: [null, ""],
    };
    vi.mocked(api.catalog).mockResolvedValue({
      plugins: [plugin, unconfigured],
      plugins_rev: 1,
    });
    wrap(<SettingsPage section="plugins" />);
    expect(
      await screen.findByRole("switch", { name: "Enable Tasks" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Origin unknown · Connects to the configured server · Never reads private notes",
      ),
    ).toBeTruthy();
  });
  it("does not enable until the owner accepts the permission dialog", async () => {
    const enable = vi
      .spyOn(api, "enablePlugin")
      .mockResolvedValue({ ...plugin, switch: "on", state: "enabled" });
    wrap(<SettingsPage section="plugins" />);
    fireEvent.click(
      await screen.findByRole("switch", { name: "Enable Tasks" }),
    );
    expect(enable).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("dialog", { name: "Turn on Tasks?" }),
    ).toBeTruthy();
    expect(screen.getByText("Read your notes")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() =>
      expect(enable).toHaveBeenCalledWith("tasks", ["notes.read", "annotate"]),
    );
  });
  it("environment-pinned plugins provide no editable switch", async () => {
    vi.mocked(api.catalog).mockResolvedValue({
      plugins: [{ ...plugin, pinned_by_env: true }],
      plugins_rev: 1,
    });
    wrap(<SettingsPage section="plugins" />);
    expect(
      await screen.findByText("Set in the environment · Off"),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });
  it("data deletion names the count and preserves notes before submitting", async () => {
    vi.spyOn(api, "pluginSettings").mockResolvedValue({
      schema: { type: "object", properties: {} },
      values: {},
      secrets: {},
    });
    const remove = vi.spyOn(api, "deletePluginData").mockResolvedValue();
    wrap(<SettingsPage section="plugins/tasks" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete this plugin’s data…" }),
    );
    expect(remove).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("dialog", { name: "Delete Tasks’s data?" }),
    ).toBeTruthy();
    expect(screen.getByText(/This deletes 2 plugin records/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete 2 records" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("tasks"));
  });
});
describe("quiet slots", () => {
  it("draws no output or placeholder chrome while plugins are off", () => {
    client.setQueryData(["manifest"], { ui: 1, plugins_rev: 1, plugins: [] });
    const note = {
      id: "n",
      suggestions: [
        {
          id: "s",
          plugin: "tasks",
          status: "pending",
          payload: { path: "task" },
          action: "add_label",
        },
      ],
      annotations: [
        {
          id: "a",
          plugin: "tasks",
          kind: "meta",
          payload: { type: "text", text: "2 of 5 done" },
        },
      ],
    } as unknown as Note;
    const { container } = wrap(
      <>
        <ReviewLine />
        <SuggestionLine note={note} />
        <EntryMeta note={note} />
        <NotePanel note={note} />
      </>,
    );
    expect(container.childElementCount).toBe(0);
  });
  it("keeps one suggestion row with three pills and an explicit overflow control", async () => {
    client.setQueryData(["manifest"], {
      ui: 1,
      plugins_rev: 1,
      plugins: [
        { ...plugin, state: undefined },
        { ...plugin, id: "another", position: 1, state: undefined },
      ],
    });
    const suggestions = Array.from({ length: 6 }, (_, i) => ({
      id: String(i),
      plugin: i < 3 ? "tasks" : "another",
      status: "pending",
      action: "add_label",
      payload: { path: `label${i}` },
      reason: "",
    }));
    const note = { id: "n", suggestions, annotations: [] } as unknown as Note;
    wrap(<SuggestionLine note={note} />);
    expect(screen.getAllByRole("button", { name: /^Add #label/ })).toHaveLength(
      3,
    );
    expect(screen.getByRole("group", { name: "Suggestions" })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "+3 suggestions · Show more" }),
    );
    expect(screen.getAllByRole("button", { name: /^Add #label/ })).toHaveLength(
      6,
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add #label3" }),
    );
  });
  it("names each pill's plugin for assistive tech and dismisses the whole row", async () => {
    const manifest = {
      ui: 1,
      plugins_rev: 1,
      plugins: [{ ...plugin, state: undefined }],
    };
    client.setQueryData(["manifest"], manifest);
    vi.spyOn(api, "manifest").mockResolvedValue(manifest);
    const decide = vi
      .spyOn(api, "decideSuggestion")
      .mockResolvedValue({} as never);
    const suggestions = [0, 1].map((i) => ({
      id: `s${i}`,
      plugin: "tasks",
      status: "pending",
      action: "add_label",
      payload: { path: `label${i}` },
      reason: "Seen in similar notes",
    }));
    const note = { id: "n", suggestions, annotations: [] } as unknown as Note;
    wrap(<SuggestionLine note={note} />);
    const pill = screen.getByRole("button", { name: "Add #label0" });
    expect(
      document.getElementById(pill.getAttribute("aria-describedby")!)
        ?.textContent,
    ).toBe("Suggested by Tasks: Seen in similar notes");
    expect(
      screen.getByRole("button", { name: "Dismiss #label1" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss 2 suggestions" }),
    );
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(2));
    expect(decide).toHaveBeenCalledWith("s0", "dismiss");
    expect(decide).toHaveBeenCalledWith("s1", "dismiss");
  });
  it("moves focus to the next suggestion, then to the note, as suggestions are dismissed", async () => {
    const manifest = {
      ui: 1,
      plugins_rev: 1,
      plugins: [{ ...plugin, state: undefined }],
    };
    client.setQueryData(["manifest"], manifest);
    vi.spyOn(api, "manifest").mockResolvedValue(manifest);
    vi.spyOn(api, "decideSuggestion").mockResolvedValue({} as never);
    const pending = (...ids: string[]) => (
      <QueryClientProvider client={client}>
        <article aria-label="Note">
          {ids.length > 0 && (
            <SuggestionLine
              note={
                {
                  id: "n",
                  annotations: [],
                  suggestions: ids.map((id) => ({
                    id,
                    plugin: "tasks",
                    status: "pending",
                    action: "add_label",
                    payload: { path: id },
                  })),
                } as unknown as Note
              }
            />
          )}
        </article>
      </QueryClientProvider>
    );
    const { rerender } = render(pending("one", "two"));
    const dismiss = async (name: string, ...left: string[]) => {
      const button = screen.getByRole("button", { name }) as HTMLButtonElement;
      button.focus();
      await act(async () => fireEvent.click(button));
      rerender(pending(...left));
    };
    await dismiss("Dismiss #one", "two");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Dismiss #two" }),
    );
    await dismiss("Dismiss #two");
    expect(document.activeElement).toBe(
      screen.getByRole("article", { name: "Note" }),
    );
  });
  it("shows a pill's provenance on a touch long-press without accepting it", async () => {
    const manifest = {
      ui: 1,
      plugins_rev: 1,
      plugins: [{ ...plugin, state: undefined }],
    };
    client.setQueryData(["manifest"], manifest);
    vi.spyOn(api, "manifest").mockResolvedValue(manifest);
    const decide = vi
      .spyOn(api, "decideSuggestion")
      .mockResolvedValue({} as never);
    const suggestions = [
      {
        id: "s0",
        plugin: "tasks",
        status: "pending",
        action: "add_label",
        payload: { path: "garden" },
        reason: "Seen in similar notes",
      },
    ];
    const note = { id: "n", suggestions, annotations: [] } as unknown as Note;
    wrap(
      <ToastProvider>
        <SuggestionLine note={note} />
      </ToastProvider>,
    );
    const pill = screen.getByRole("button", { name: "Add #garden" });
    fireEvent.pointerDown(pill, { pointerType: "touch" });
    await act(() => new Promise((done) => setTimeout(done, 550)));
    expect(screen.getByRole("status").textContent).toContain(
      "Suggested by Tasks: Seen in similar notes",
    );
    fireEvent.pointerUp(pill, { pointerType: "touch" });
    fireEvent.click(pill);
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(decide).not.toHaveBeenCalled();
    fireEvent.pointerDown(pill, { pointerType: "touch" });
    fireEvent.pointerUp(pill, { pointerType: "touch" });
    fireEvent.click(pill);
    await waitFor(() => expect(decide).toHaveBeenCalledWith("s0", "accept"));
  });
  it("draws the daily slip's note rendered, archives it with feedback and refreshes the slip", async () => {
    const manifest = {
      ui: 1,
      plugins_rev: 1,
      plugins: [
        { ...plugin, state: undefined, contributes: { slip: { title: "" } } },
      ],
    };
    client.setQueryData(["manifest"], manifest);
    vi.spyOn(api, "manifest").mockResolvedValue(manifest);
    const created = "2025-10-21T08:00:00Z";
    vi.spyOn(api, "request")
      .mockResolvedValueOnce({
        slip: {
          plugin_id: "tasks",
          note_id: "old",
          payload: null,
          note: {
            id: "old",
            body: "An *old* thought",
            html: "<p>An <em>old</em> thought</p>",
            created_at: created,
          },
          updated_at: created,
        },
      })
      .mockResolvedValue({ slip: null });
    const flags = vi.spyOn(api, "flags").mockResolvedValue({} as never);
    wrap(
      <ToastProvider>
        <DailySlip />
      </ToastProvider>,
    );
    expect((await screen.findByText("old")).tagName).toBe("EM");
    expect(screen.queryByText(/\*old\*/)).toBeNull();
    expect(
      screen.getByText(
        `From your notes · ${new Date(created).toLocaleDateString(undefined, {
          dateStyle: "long",
        })}`,
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Open" }).getAttribute("href"),
    ).toBe("/n/old");
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    await waitFor(() =>
      expect(flags).toHaveBeenCalledWith("old", { archived: true }),
    );
    expect(await screen.findByText("Archived")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("old")).toBeNull());
  });
});

describe("review and result safety", () => {
  it("waits for the server’s nested-label impact count before enabling Apply", async () => {
    vi.spyOn(api, "manifest").mockResolvedValue({
      ui: 1,
      plugins_rev: 1,
      plugins: [{ ...plugin, state: undefined }],
    });
    vi.spyOn(api, "suggestions").mockResolvedValue({
      suggestions: [
        {
          id: "label-change",
          plugin: "tasks",
          note_id: null,
          note_version: null,
          action: "label_change",
          payload: { old: "project", new: "work" },
          reason: "Join the labels",
          status: "pending",
          confidence: null,
          change_seq: 1,
          created_at: "2026-10-14T08:00:00Z",
          decided_at: null,
        },
      ],
    });
    let resolve: (value: { notes: number }) => void = () => {};
    vi.spyOn(api, "request").mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }) as never,
    );
    wrap(<ReviewPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Compare #project → #work" }),
    );
    const apply = screen.getByRole("button", { name: "Apply" });
    expect((apply as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Counting affected notes…")).toBeTruthy();
    resolve({ notes: 12 });
    await waitFor(() =>
      expect(
        screen.getByText("12 notes will change, including nested labels."),
      ).toBeTruthy(),
    );
    expect((apply as HTMLButtonElement).disabled).toBe(false);
    expect(api.request).toHaveBeenCalledWith("/api/v1/labels/impact", {
      method: "POST",
      body: { old: "project", new: "work" },
    });
  });
  it("retries an uncertain Save as note with the same idempotency key", async () => {
    const { default: CommandResult } =
      await import("../src/features/CommandResult");
    const create = vi
      .spyOn(api, "createNote")
      .mockRejectedValueOnce(new Error("Connection interrupted"))
      .mockResolvedValueOnce({ id: "new" } as Note);
    vi.spyOn(api, "manifest").mockResolvedValue({
      ui: 1,
      plugins_rev: 1,
      plugins: [{ ...plugin, state: "enabled", switch: "on" }],
    });
    wrap(
      <CommandResult
        value={{ type: "text", text: "Keep this result" }}
        origin={{ plugin: plugin.id, command: "show" }}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Save as note" }),
    );
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Save as note" }));
    await screen.findByRole("button", { name: "Saved as note" });
    expect(
      screen.getByRole("link", { name: "Open note" }).getAttribute("href"),
    ).toBe("/n/new");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0][1]).toBe(create.mock.calls[1][1]);
    expect(create.mock.calls[0][0]).toBe("Keep this result");
  });
  it("names devices by browser, marks this one active and revokes through a confirm", async () => {
    const agent =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
    const session = {
      id: "this",
      kind: "session",
      name: agent,
      client: null,
      scope: "notes",
      private_ok: true,
      external_ok: true,
      created_at: "2026-10-21T08:00:00Z",
      last_used_at: null,
      expires_at: null,
      current: true,
    };
    vi.spyOn(api, "credentials").mockResolvedValue([
      session,
      {
        ...session,
        id: "other",
        name: "Firefox/140.0 (X11; Linux x86_64)",
        current: false,
      },
    ]);
    const revoke = vi.spyOn(api, "revokeCredential").mockResolvedValue();
    wrap(<SettingsPage section="devices" />);
    const name = await screen.findByText("Chrome on macOS");
    expect(name.getAttribute("title")).toBe(agent);
    expect(screen.getByText("This browser · Active now")).toBeTruthy();
    expect(screen.queryByText(/private notes/)).toBeNull();
    expect(screen.getByText(/^Signed in /)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Revoke Firefox on Linux" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Revoke Firefox on Linux?",
    });
    expect(revoke).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Revoke access" }),
    );
    vi.mocked(api.credentials).mockResolvedValue([session]);
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("other"));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Revoke Chrome on macOS" }),
      ),
    );
  });
  it("starts a fresh token after a cancelled or completed privileged form", async () => {
    vi.spyOn(api, "credentials").mockResolvedValue([]);
    const create = vi
      .spyOn(api, "createToken")
      .mockResolvedValue({ id: "pat", token: "private_one_time_value" });
    wrap(<SettingsPage section="tokens" />);
    const open = () => {
      fireEvent.click(screen.getByRole("button", { name: "Create token" }));
      return within(
        screen.getByRole("dialog", { name: "Create an access token" }),
      );
    };
    const fillPrivileged = (dialog: ReturnType<typeof within>) => {
      fireEvent.change(dialog.getByLabelText("Name"), {
        target: { value: "Privileged agent" },
      });
      fireEvent.change(dialog.getByLabelText("Scope"), {
        target: { value: "write" },
      });
      fireEvent.click(dialog.getByLabelText("Include private notes"));
      fireEvent.click(dialog.getByLabelText("Include external-origin notes"));
      fireEvent.change(dialog.getByLabelText("Access duration"), {
        target: { value: "custom" },
      });
      fireEvent.change(dialog.getByLabelText(/Expires at/), {
        target: { value: "2099-01-01T00:00" },
      });
    };
    const checkDefaults = (dialog: ReturnType<typeof within>) => {
      expect((dialog.getByLabelText("Name") as HTMLInputElement).value).toBe(
        "",
      );
      expect((dialog.getByLabelText("Scope") as HTMLSelectElement).value).toBe(
        "read",
      );
      expect(
        (dialog.getByLabelText("Include private notes") as HTMLInputElement)
          .checked,
      ).toBe(false);
      expect(
        (
          dialog.getByLabelText(
            "Include external-origin notes",
          ) as HTMLInputElement
        ).checked,
      ).toBe(false);
      expect(
        (dialog.getByLabelText("Access duration") as HTMLSelectElement).value,
      ).toBe("30");
    };
    const first = open();
    fillPrivileged(first);
    fireEvent.click(first.getByRole("button", { name: "Cancel" }));
    const second = open();
    checkDefaults(second);
    fillPrivileged(second);
    fireEvent.click(second.getByRole("button", { name: "Create token" }));
    await screen.findByText("private_one_time_value");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "write",
        private_ok: true,
        external_ok: true,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const third = open();
    checkDefaults(third);
    fireEvent.change(third.getByLabelText("Name"), {
      target: { value: "Reader" },
    });
    fireEvent.click(third.getByRole("button", { name: "Create token" }));
    await waitFor(() =>
      expect(create).toHaveBeenLastCalledWith({
        name: "Reader",
        scope: "read",
        client: "script",
        private_ok: false,
        external_ok: false,
        expires_at: expect.any(String),
      }),
    );
  });

  it("connects a status monitor with scoped instructions even when MCP is off", async () => {
    vi.spyOn(api, "meta").mockResolvedValue({
      public_url: "https://notes.test",
      mcp_url: null,
    } as Awaited<ReturnType<typeof api.meta>>);
    const create = vi
      .spyOn(api, "createToken")
      .mockResolvedValue({ id: "monitor", token: "monitor_secret" });
    wrap(<SettingsPage section="agents" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect an agent" }),
    );
    const form = within(
      screen.getByRole("dialog", { name: "Connect an agent" }),
    );
    expect(form.queryByRole("option", { name: "Codex" })).toBeNull();
    fireEvent.change(form.getByLabelText("Client"), {
      target: { value: "monitor" },
    });
    fireEvent.change(form.getByLabelText("Name"), {
      target: { value: "Health checker" },
    });
    fireEvent.click(form.getByRole("button", { name: "Create token" }));
    const receipt = within(
      await screen.findByRole("dialog", { name: "Copy your token now" }),
    );
    expect(receipt.getByText("monitor_secret")).toBeTruthy();
    const instructions = receipt.getByText(
      /curl.*api\/v1\/status/s,
    ).textContent;
    expect(instructions).toContain("$SPUNTO_TOKEN");
    expect(instructions).not.toContain("monitor_secret");
    expect(create).toHaveBeenCalledWith({
      name: "Health checker",
      client: "monitor",
      scope: "status",
      private_ok: false,
      external_ok: false,
      expires_at: expect.any(String),
    });
  });

  it("holds the one-time token outside QueryClient mutation data", async () => {
    vi.spyOn(api, "credentials").mockResolvedValue([]);
    vi.spyOn(api, "createToken").mockResolvedValue({
      id: "pat",
      token: "test_one_time_secret",
    });
    wrap(<SettingsPage section="tokens" />);
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Test agent" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Create token" })[1]);
    await screen.findByText("test_one_time_secret");
    // A stray backdrop click or Escape must not lose the only copy.
    const receipt = screen.getByRole("dialog", { name: "Copy your token now" });
    fireEvent.click(receipt, { clientX: 10, clientY: 10 });
    fireEvent(receipt, new Event("cancel", { cancelable: true }));
    expect(screen.getByText("test_one_time_secret")).toBeTruthy();
    expect(
      JSON.stringify(
        client
          .getMutationCache()
          .getAll()
          .map((m) => m.state.data),
      ),
    ).not.toContain("test_one_time_secret");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText("test_one_time_secret")).toBeNull();
  });
});

describe("live instance appearance", () => {
  it("applies a refreshed instance theme from the settings cache on every route", async () => {
    const { useInstanceAppearance } =
      await import("../src/features/Appearance");
    const Observer = () => {
      useInstanceAppearance(true);
      return null;
    };
    document.cookie = "theme=; Max-Age=0; Path=/";
    client.setQueryData(["settings"], {
      theme: "carta",
      plugin_order: [],
      hidden_views: [],
      hidden_mcp_tools: [],
    });
    wrap(<Observer />);
    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe("carta"),
    );
    client.setQueryData(["settings"], {
      theme: "salvia",
      plugin_order: [],
      hidden_views: [],
      hidden_mcp_tools: [],
    });
    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe("salvia"),
    );
  });
  it("keeps this device’s theme and mode when another device changes the instance", async () => {
    const { useInstanceAppearance } =
      await import("../src/features/Appearance");
    const Observer = () => {
      useInstanceAppearance(true);
      return null;
    };
    document.cookie = `theme=${encodeURIComponent(JSON.stringify({ theme: "ardesia", mode: "dark", reading: "sans", size: "l" }))}; Path=/`;
    client.setQueryData(["settings"], {
      theme: "carta",
      plugin_order: [],
      hidden_views: [],
      hidden_mcp_tools: [],
    });
    wrap(<Observer />);
    client.setQueryData(["settings"], {
      theme: "salvia",
      plugin_order: [],
      hidden_views: [],
      hidden_mcp_tools: [],
    });
    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe("ardesia"),
    );
    expect(document.documentElement.dataset.mode).toBe("dark");
    expect(document.documentElement.dataset.reading).toBe("sans");
    expect(document.documentElement.dataset.size).toBe("l");
    document.cookie = "theme=; Max-Age=0; Path=/";
  });
});

describe("unavailable plugin prerequisites", () => {
  it("disables activation while leaving configuration accessible", async () => {
    const blocked = [
      {
        ...plugin,
        id: "email-in",
        name: "Email",
        category: "capture",
        can_enable: false,
        availability_reason: "Needs a mailbox username",
      },
      {
        ...imagePlugin,
        can_enable: false,
        availability_reason: "Needs a vision model. AI is off.",
      },
    ];
    vi.mocked(api.catalog).mockResolvedValue({
      plugins: blocked,
      plugins_rev: 1,
    });
    const enable = vi.spyOn(api, "enablePlugin");
    wrap(<SettingsPage section="plugins" />);
    for (const item of blocked) {
      const toggle = await screen.findByRole("switch", {
        name: `Enable ${item.name}`,
      });
      expect((toggle as HTMLInputElement).disabled).toBe(true);
      expect((toggle as HTMLInputElement).checked).toBe(false);
      expect(
        screen.getByRole("link", { name: item.name }).getAttribute("href"),
      ).toBe(`/settings/plugins/${item.id}`);
      expect(
        screen.getByText(item.availability_reason, { exact: false }),
      ).toBeTruthy();
    }
    expect(enable).not.toHaveBeenCalled();
  });
});

it("keeps pending proposals usable without repeating saved label receipts inline", async () => {
  const manifest = {
    ui: 1,
    plugins_rev: 1,
    plugins: [{ ...plugin, state: "enabled" }],
  };
  client.setQueryData(["manifest"], manifest);
  vi.spyOn(api, "manifest").mockResolvedValue(manifest);
  const note = {
    id: "receipt-note",
    suggestions: [
      {
        id: "recent",
        plugin: "tasks",
        status: "accepted",
        action: "add_label",
        receipt: { note_version: 3, undoable: true },
        payload: { path: "garden" },
      },
      {
        id: "pending",
        plugin: "tasks",
        status: "pending",
        action: "add_label",
        payload: { path: "recipes" },
      },
    ],
  } as unknown as Note;
  wrap(<SuggestionLine note={note} />);
  expect(screen.queryByText("Added #garden")).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Add #recipes" })
      .disabled,
  ).toBe(false);
});

it("opens the details of an off bundled plugin and enables it with a separate one-tap switch", async () => {
  vi.mocked(api.catalog).mockResolvedValue({
    plugins: [
      {
        ...plugin,
        origin: "bundled",
        state: "disabled",
        switch: "off",
        review_required: false,
        review_token: "fixture-review",
      },
    ],
    plugins_rev: 1,
  });
  const enable = vi.spyOn(api, "enablePlugin").mockResolvedValue({
    ...plugin,
    state: "enabled",
    switch: "on",
  });
  wrap(<SettingsPage section="plugins" />);
  expect(
    (await screen.findByRole("link", { name: "Tasks" })).getAttribute("href"),
  ).toBe("/settings/plugins/tasks");
  fireEvent.click(screen.getByRole("switch", { name: "Enable Tasks" }));
  await waitFor(() =>
    expect(enable).toHaveBeenCalledExactlyOnceWith(
      "tasks",
      plugin.permissions,
      "fixture-review",
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each(["plugins", "plugins/tasks"])(
  "allows explicit review for an environment-pinned plugin forced off pending consent on %s",
  async (section) => {
    const changed = {
      ...plugin,
      pinned_by_env: true,
      switch: "off",
      state: "waiting",
      review_required: true,
      can_review_pinned: true,
      review_token: "changed-review",
    };
    vi.mocked(api.catalog).mockResolvedValue({
      plugins: [changed],
      plugins_rev: 1,
    });
    vi.spyOn(api, "pluginSettings").mockResolvedValue({
      schema: { type: "object", properties: {} },
      values: {},
      secrets: {},
    });
    const enable = vi.spyOn(api, "enablePlugin").mockResolvedValue({
      ...changed,
      state: "enabled",
      switch: "on",
      can_review_pinned: false,
    });
    wrap(<SettingsPage section={section} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Review Tasks" }),
    );
    expect(screen.queryByRole("switch", { name: "Enable Tasks" })).toBeNull();
    expect(enable).not.toHaveBeenCalled();
    const review = await screen.findByRole("dialog", {
      name: "Turn on Tasks?",
    });
    fireEvent.click(within(review).getByRole("button", { name: "Turn on" }));
    await waitFor(() =>
      expect(enable).toHaveBeenCalledExactlyOnceWith(
        "tasks",
        changed.permissions,
        "changed-review",
      ),
    );
  },
);

it("saves plugin settings when browser storage is blocked and keeps no empty device entry", async () => {
  vi.mocked(api.catalog).mockResolvedValue({
    plugins: [{ ...plugin, state: "enabled", switch: "on" }],
    plugins_rev: 1,
  });
  vi.spyOn(api, "pluginSettings").mockResolvedValue({
    schema: {
      type: "object",
      properties: { heading: { type: "string", title: "Heading" } },
    },
    values: { heading: "Before" },
    secrets: {},
  });
  const save = vi
    .spyOn(api, "savePluginSettings")
    .mockResolvedValue({} as never);
  const submit = async (value: string) => {
    const field = await screen.findByLabelText("Heading");
    fireEvent.change(field, { target: { value } });
    fireEvent.submit(field.closest("form")!);
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith("tasks", { heading: value }),
    );
  };
  const key = "spunto-plugin-device-tasks";
  localStorage.setItem(key, "{}");
  wrap(<SettingsPage section="plugins/tasks" />);
  await submit("After");
  expect(localStorage.getItem(key)).toBeNull();
  for (const method of ["setItem", "removeItem"] as const)
    vi.spyOn(Storage.prototype, method).mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
  await waitFor(() =>
    expect(
      (screen.getByLabelText("Heading") as HTMLInputElement).disabled,
    ).toBe(false),
  );
  await submit("Later");
});

function online(value: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(value);
  fireEvent(window, new Event(value ? "online" : "offline"));
}
function reviewQueue() {
  const suggestion = (id: string) => ({
    id,
    plugin: "tasks",
    note_id: null,
    action: "add_label",
    payload: { path: id },
    status: "pending",
  });
  const manifest = {
    ui: 1,
    plugins_rev: 1,
    plugins: [{ ...plugin, state: "enabled" }],
  };
  vi.spyOn(api, "manifest").mockResolvedValue(manifest as never);
  return vi.spyOn(api, "suggestions").mockResolvedValue({
    suggestions: [suggestion("first"), suggestion("second")],
  } as never);
}
it("sends one decision per suggestion however fast the review keys are pressed", async () => {
  const list = reviewQueue();
  let finish!: () => void;
  const decide = vi.spyOn(api, "decideSuggestion").mockImplementation(
    () =>
      new Promise((done) => {
        finish = () => done({} as never);
      }),
  );
  wrap(<ReviewPage />);
  fireEvent.click(await screen.findByRole("button", { name: "One by one" }));
  const dialog = document.body.appendChild(document.createElement("dialog"));
  dialog.setAttribute("open", "");
  fireEvent.keyDown(document.body, { key: "a" });
  dialog.remove();
  fireEvent.keyDown(document.body, { key: "a", repeat: true });
  fireEvent.keyDown(document.body, { key: "a", metaKey: true });
  expect(decide).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: "a" });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^Apply/ })).toHaveProperty(
      "disabled",
      true,
    ),
  );
  fireEvent.keyDown(document.body, { key: "x" });
  // The list is slow to come back: the decided suggestion is gone meanwhile.
  list.mockReturnValue(new Promise(() => {}));
  await act(async () => finish());
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^Apply/ })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  expect(decide.mock.calls.map(([id, action]) => [id, action])).toEqual([
    ["first", "accept"],
  ]);
  fireEvent.keyDown(document.body, { key: "x" });
  await waitFor(() =>
    expect(decide).toHaveBeenLastCalledWith("second", "dismiss"),
  );
});
it("follows the connection in Review without another reason to redraw", async () => {
  reviewQueue();
  const decide = vi.spyOn(api, "decideSuggestion");
  wrap(<ReviewPage />);
  const names = (await screen.findAllByRole("article")).flatMap((card) =>
    within(card)
      .getAllByRole("button")
      .map((button) => [button.textContent, card.textContent]),
  );
  expect(names).toHaveLength(4);
  for (const action of ["Apply", "Dismiss"])
    for (const title of ["Add #first", "Add #second"])
      expect(
        screen.getByRole("button", { name: `${action} ${title}` }),
      ).toBeTruthy();
  online(false);
  expect(
    screen.getAllByRole("button", { name: /^Needs a connection/ }),
  ).toHaveLength(2);
  for (const dismiss of screen.getAllByRole("button", { name: /^Dismiss/ }))
    expect(dismiss).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "One by one" }));
  fireEvent.keyDown(document.body, { key: "x" });
  online(true);
  expect(screen.getByRole("button", { name: /^Apply/ })).toHaveProperty(
    "disabled",
    false,
  );
  expect(decide).not.toHaveBeenCalled();
});
it("runs a note panel command once and shows that it is running", async () => {
  const panel = {
    ...plugin,
    state: "enabled",
    contributes: { panel: { title: "Tasks", mode: "live" } },
  };
  vi.spyOn(api, "manifest").mockResolvedValue({
    ui: 1,
    plugins_rev: 1,
    plugins: [panel],
  } as never);
  const load = vi
    .spyOn(api, "pluginPanel")
    .mockResolvedValue([
      { type: "command", id: "sum-up", title: "Sum up" },
    ] as never);
  const command = vi
    .spyOn(api, "command")
    .mockReturnValue(new Promise(() => {}));
  online(false);
  wrap(<NotePanel note={{ id: "n1", version: 1 } as Note} />);
  await waitFor(() => expect(api.manifest).toHaveBeenCalled());
  expect(load).not.toHaveBeenCalled();
  online(true);
  const run = await screen.findByRole("button", {
    name: "Sum up",
    hidden: true,
  });
  fireEvent.click(run);
  expect((await screen.findByText("Running…")).getAttribute("role")).toBe(
    "status",
  );
  fireEvent.click(run);
  expect(command).toHaveBeenCalledTimes(1);
});
it("does not claim there are no tokens when the list could not be loaded", async () => {
  vi.spyOn(api, "credentials").mockRejectedValue(new Error("Connection lost"));
  vi.spyOn(api, "meta").mockResolvedValue({} as never);
  wrap(<SettingsPage section="tokens" />);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Connection lost",
  );
  expect(screen.queryByText("No access tokens yet.")).toBeNull();
  vi.mocked(api.credentials).mockResolvedValue([]);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("No access tokens yet.")).toBeTruthy();
});
it("explains what a custom token expiry needs", async () => {
  vi.spyOn(api, "credentials").mockResolvedValue([]);
  vi.spyOn(api, "meta").mockResolvedValue({} as never);
  wrap(<SettingsPage section="tokens" />);
  fireEvent.click(await screen.findByRole("button", { name: "Create token" }));
  fireEvent.change(screen.getByLabelText("Access duration"), {
    target: { value: "custom" },
  });
  const expires = screen.getByLabelText<HTMLInputElement>(/^Expires at/);
  expect(expires.required).toBe(true);
  expect(expires.min).not.toBe("");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(expires, { target: { value: "2020-01-02T10:30" } });
  const problem = screen.getByRole("alert");
  expect(problem.textContent).toBe("This time has passed. Choose a later one.");
  expect(expires.getAttribute("aria-describedby")).toBe(problem.id);
  fireEvent.change(expires, { target: { value: "2099-01-02T10:30" } });
  expect(screen.queryByRole("alert")).toBeNull();
});

const enabled = { ...plugin, state: "enabled", switch: "on" } as Plugin;
function suggested(
  action: string,
  payload: Record<string, unknown>,
  id = "s1",
): Suggestion {
  return {
    id,
    plugin: "tasks",
    note_id: "n",
    note_version: 3,
    action,
    payload,
    reason: "",
    status: "pending",
  } as unknown as Suggestion;
}
function useManifestOf(values: Record<string, unknown> = {}) {
  const manifest = { ui: 1, plugins_rev: 1, plugins: [enabled], ...values };
  client.setQueryData(["manifest"], manifest);
  return vi.spyOn(api, "manifest").mockResolvedValue(manifest as never);
}
const suggestionLine = (...suggestions: Suggestion[]) =>
  wrap(
    <SuggestionLine
      note={{ id: "n", suggestions, annotations: [] } as unknown as Note}
    />,
  );
const control = (name: string | RegExp) =>
  screen.getByRole<HTMLButtonElement>("button", { name });

it("leaves browser shortcuts on a focused suggestion alone", async () => {
  useManifestOf();
  const decide = vi
    .spyOn(api, "decideSuggestion")
    .mockResolvedValue({} as never);
  suggestionLine(suggested("add_label", { path: "garden" }));
  const pill = control("Add #garden");
  fireEvent.keyDown(pill, { key: "a", ctrlKey: true });
  fireEvent.keyDown(pill, { key: "a", metaKey: true });
  fireEvent.keyDown(pill, { key: "x", metaKey: true });
  fireEvent.keyDown(pill, { key: "x", altKey: true });
  await act(async () => {});
  expect(decide).not.toHaveBeenCalled();
  fireEvent.keyDown(pill, { key: "a" });
  await waitFor(() =>
    expect(decide.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ["s1", "accept"],
    ]),
  );
});

it("decides all suggestions once, reports the ones that failed and refreshes once", async () => {
  useManifestOf();
  let refuse!: () => void;
  const decide = vi
    .spyOn(api, "decideSuggestion")
    .mockReturnValueOnce(
      new Promise((_, reject) => {
        refuse = () => reject(new Error("The note changed."));
      }),
    )
    .mockResolvedValue({} as never);
  const refresh = vi.spyOn(client, "invalidateQueries");
  suggestionLine(
    ...["one", "two", "three"].map((path) =>
      suggested("add_label", { path }, path),
    ),
  );
  fireEvent.keyDown(control("Add #one"), { key: "a" });
  // A second press while the first is running decides nothing twice.
  await waitFor(() => expect(control("Add #one").disabled).toBe(true));
  fireEvent.keyDown(control("Add #one"), { key: "a" });
  await act(async () => refuse());
  expect((await screen.findByRole("alert")).textContent).toBe(
    "1 suggestion could not be updated. The note changed.",
  );
  expect(decide.mock.calls.map(([id]) => id)).toEqual(["one", "two", "three"]);
  expect(
    refresh.mock.calls.filter(([filter]) => filter?.queryKey?.[0] === "note"),
  ).toHaveLength(1);
});

describe.each(["Review", "the note"])(
  "comparing a suggestion in %s",
  (place) => {
    async function compare(suggestion: Suggestion, open: string) {
      useManifestOf();
      vi.spyOn(api, "suggestions").mockResolvedValue({
        suggestions: [suggestion],
      });
      if (place === "Review") {
        wrap(<ReviewPage />);
        fireEvent.click(
          await screen.findByRole("button", { name: /^Compare/ }),
        );
      } else {
        suggestionLine(suggestion);
        fireEvent.click(control(open));
      }
      return within(await screen.findByRole("dialog"));
    }
    const rewrite = suggested("replace_body", { body: "new words" });
    const body = (text: string, version = 3) =>
      ({ id: "n", title: "Plan", body: text, version }) as never;

    it("waits for the note, and says so when it cannot be loaded", async () => {
      let fail!: (error: Error) => void;
      const load = vi.spyOn(api, "note").mockReturnValue(
        new Promise((_, reject) => {
          fail = reject;
        }),
      );
      const dialog = await compare(rewrite, "Review edit");
      const apply = () =>
        dialog.getByRole<HTMLButtonElement>("button", { name: "Apply" });
      await dialog.findByText("Loading note…");
      expect(apply().disabled).toBe(true);
      load.mockRejectedValue(new Error("Connection lost"));
      await act(async () => fail(new Error("Connection lost")));
      expect((await dialog.findByRole("alert")).textContent).toBe(
        "Connection lost",
      );
      expect(apply().disabled).toBe(true);
      load.mockResolvedValue(body("old words", 4));
      fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
      expect(
        await dialog.findByText(
          "The note changed. Read the latest version before accepting.",
        ),
      ).toBeTruthy();
      expect(apply().disabled).toBe(true);
    });

    it("applies a rewrite only while a change is ticked and shows a refusal in the dialog", async () => {
      vi.spyOn(api, "note").mockResolvedValue(body("old words"));
      const decide = vi
        .spyOn(api, "decideSuggestion")
        .mockRejectedValue(
          new ApiError(409, "suggestion_stale", undefined, "The note changed."),
        );
      const dialog = await compare(rewrite, "Review edit");
      const change = await dialog.findByRole("checkbox", { name: "Change 1" });
      const apply = dialog.getByRole<HTMLButtonElement>("button", {
        name: "Apply",
      });
      await waitFor(() => expect(apply.disabled).toBe(false));
      fireEvent.click(change);
      expect(apply.disabled).toBe(true);
      fireEvent.click(change);
      expect(apply.disabled).toBe(false);
      fireEvent.click(apply);
      expect((await dialog.findByRole("alert")).textContent).toBe(
        "The note changed.",
      );
      expect(decide).toHaveBeenCalledExactlyOnceWith("s1", "accept");
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("merges only the two versions that were compared", async () => {
      const versions: Record<string, number> = { n: 3, other: 7 };
      vi.spyOn(api, "note").mockImplementation(
        async (id) =>
          ({
            id,
            title: id,
            body: `${id} text`,
            version: versions[id],
          }) as never,
      );
      const merge = suggested("merge_notes", {
        source_id: "other",
        target_id: "n",
        source_version: 7,
        target_version: 3,
      });
      const dialog = await compare(merge, "Compare notes");
      const apply = () =>
        dialog.getByRole<HTMLButtonElement>("button", {
          name: /^(Apply|Merge notes)$/,
        });
      await dialog.findByText("other text");
      await waitFor(() => expect(apply().disabled).toBe(false));
      versions.other = 8;
      await act(() =>
        client.invalidateQueries({ queryKey: ["note", "other"] }),
      );
      expect(await dialog.findByRole("alert")).toBeTruthy();
      expect(apply().disabled).toBe(true);
    });
  },
);

it("keeps the first of two quick arrangement changes", async () => {
  const views = ["a", "b"].map((id) => ({ id, title: `View ${id}` }));
  vi.mocked(api.catalog).mockResolvedValue({
    plugins: [{ ...enabled, contributes: { views } } as Plugin],
    plugins_rev: 1,
  });
  const save = vi
    .spyOn(api, "saveSettings")
    .mockImplementation(
      async (values) => ({ ...(await loaded), ...values }) as never,
    );
  const loaded = api.settings();
  wrap(<SettingsPage section="plugins" />);
  const box = (name: string) =>
    screen.findByRole<HTMLInputElement>("checkbox", { name, hidden: true });
  const first = await box("Show View a in the rail");
  // Whatever still asks for the settings gets no answer for now.
  vi.mocked(api.settings).mockReturnValue(new Promise(() => {}));
  fireEvent.click(first);
  await waitFor(() => expect(first.checked).toBe(false));
  await waitFor(() => expect(first.disabled).toBe(false));
  fireEvent.click(await box("Show View b in the rail"));
  await waitFor(() =>
    expect(save.mock.lastCall?.[0]).toEqual({
      hidden_views: ["tasks/a", "tasks/b"],
    }),
  );
});

describe("plugin views in the rail", () => {
  const other = {
    ...enabled,
    id: "stats",
    position: 1,
    contributes: { views: [{ id: "stats", title: "Statistics" }] },
  } as Plugin;
  const rail = () =>
    wrap(
      <ToastProvider>
        <PluginRailViews />
      </ToastProvider>,
    );
  afterEach(() => {
    localStorage.clear();
    history.replaceState(null, "", "/");
  });

  it("knows the hidden views without the owner's settings and lets only owners pin", async () => {
    useManifestOf({
      plugins: [enabled, other],
      hidden_views: ["tasks/tasks"],
    });
    const role = vi
      .spyOn(session, "useWorkspaceRole")
      .mockReturnValue("viewer");
    const view = rail();
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(
      ["Statistics"],
    );
    fireEvent.click(control("Show more views"));
    expect(screen.getByRole("link", { name: "Tasks" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Pin/ })).toBeNull();
    expect(api.settings).not.toHaveBeenCalled();
    view.unmount();
    role.mockReturnValue("owner");
    rail();
    fireEvent.click(control("Show more views"));
    expect(control("Pin · Tasks")).toBeTruthy();
  });

  it("says why a view could not be pinned, then pins it at once", async () => {
    const manifest = useManifestOf({
      plugins: [enabled, other],
      hidden_views: ["tasks/tasks", "stats/stats"],
    });
    const save = vi
      .spyOn(api, "saveSettings")
      .mockRejectedValueOnce(new Error("Settings are locked"));
    rail();
    fireEvent.click(control("Show more views"));
    fireEvent.click(control("Pin · Tasks"));
    expect(await screen.findByText("Settings are locked")).toBeTruthy();
    save.mockImplementation(async (values) => values as never);
    manifest.mockReturnValue(new Promise(() => {}));
    fireEvent.click(control("Pin · Tasks"));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Pin · Tasks" })).toBeNull(),
    );
    expect(save).toHaveBeenLastCalledWith({ hidden_views: ["stats/stats"] });
    expect(screen.getByRole("link", { name: "Tasks" })).toBeTruthy();
  });

  it("marks the open pinned search and the open list of due decisions", () => {
    vi.spyOn(session, "useOwner").mockReturnValue("me");
    localStorage.setItem(
      searchStorageKey("me"),
      JSON.stringify(
        ["rail", "road"].map((name) => ({
          id: name,
          name,
          query: `/search?q=${name}`,
          pinned: true,
        })),
      ),
    );
    localStorage.setItem("spunto:due-decisions:me", "1");
    useManifestOf({ plugins: [{ ...enabled, id: "decision-journal" }] });
    history.replaceState(null, "", "/search?q=rail");
    rail();
    const current = () =>
      screen
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current") === "page")
        .map((link) => link.textContent);
    expect(current()).toEqual(["rail"]);
    act(() => history.pushState(null, "", "/decisions?due=1"));
    expect(current()).toEqual(["Due for review only"]);
  });
});

it("names each copy button on the Agents page after what it copies", async () => {
  vi.spyOn(api, "meta").mockResolvedValue({
    public_url: "https://notes.example.org",
    mcp_url: "https://notes.example.org/mcp",
  } as never);
  wrap(<SettingsPage section="agents" />);
  const buttons = await screen.findAllByRole("button", {
    name: /^Copy instructions · ./,
  });
  expect(
    new Set(buttons.map((button) => button.getAttribute("aria-label"))).size,
  ).toBe(4);
});
it("says a full Review answer is a minimum, and never calls a skipped one finished", async () => {
  const list = reviewQueue();
  const [sample] = (await api.suggestions("review")).suggestions;
  list.mockResolvedValue({
    suggestions: Array.from({ length: 500 }, (_, index) => ({
      ...sample,
      id: `s${index}`,
    })),
  });
  wrap(
    <>
      <ReviewLine />
      <ReviewPage />
    </>,
  );
  expect(await screen.findByText("500+ waiting")).toBeTruthy();
  expect(screen.getByText(/^500\+ suggestions/)).toBeTruthy();
  cleanup();
  // The rest of this answer belongs to a plugin that is off here.
  list.mockResolvedValue({
    suggestions: Array.from({ length: 500 }, (_, index) => ({
      ...sample,
      id: `s${index}`,
      plugin: index ? "elsewhere" : sample.plugin,
    })),
  });
  wrap(<ReviewPage />);
  fireEvent.click(await screen.findByRole("button", { name: "One by one" }));
  fireEvent.click(screen.getByRole("button", { name: /^Skip/ }));
  expect(screen.getByRole("heading", { name: "1+ waiting" })).toBeTruthy();
  expect(screen.queryByText("All caught up")).toBeNull();
});
