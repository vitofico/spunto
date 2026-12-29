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
import { api } from "../src/lib/api";
import type { Plugin } from "../src/lib/types";
import { SettingsPage } from "../src/features/Settings";
import { ToastProvider } from "../src/components/core/Toast";
import { setLanguage } from "../src/lib/i18n";

const removed: Plugin = {
  id: "retained-demo",
  name: "Retained demo",
  version: "1",
  category: "data",
  kind: "server",
  description: "Synthetic retained plugin",
  permissions: ["notes.read", "suggest", "ai.chat"],
  permission_sentences: [
    "Reads your notes",
    "Proposes edits for your review",
    "Requires the chat model",
    "Never reads private notes",
  ],
  position: 0,
  origin: "operator",
  source_kind: "folder",
  state: "removed",
  switch: "off",
  can_enable: false,
  can_delete_data: true,
  data_count: 9,
  data_counts: {
    plugin_kv: 2,
    plugin_record: 1,
    annotation: 3,
    suggestion: 2,
    note_text: 1,
  },
  data_size_bytes: 250,
  last_run_at: 1800000000000,
  last_error: "plugin_removed",
};
const installed: Plugin = {
  ...removed,
  id: "tasks",
  name: "Tasks",
  category: "organize",
  permissions: ["notes.read", "annotate"],
  permission_sentences: ["Reads your notes", "Adds note information"],
  origin: undefined,
  state: "available",
  can_enable: undefined,
  can_delete_data: undefined,
};
const staleSettings = {
  schema: {
    type: "object",
    properties: { legacy_value: { type: "string", title: "Old setting" } },
  },
  values: { legacy_value: "Synthetic old value" },
  secrets: {},
};
let client: QueryClient;
function catalog(plugins: Plugin[]) {
  return { plugins, plugins_rev: 7 };
}
function renderPage(section: string) {
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <SettingsPage section={section} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}
function publish(plugins: Plugin[]) {
  act(() => client.setQueryData(["catalog"], catalog(plugins)));
}
beforeEach(() => {
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  vi.spyOn(api, "catalog").mockResolvedValue(catalog([removed]));
  vi.spyOn(api, "settings").mockResolvedValue({
    theme: "carta",
    plugin_order: [removed.id],
    hidden_views: [],
    hidden_mcp_tools: [],
  });
  vi.spyOn(api, "pluginSettings").mockResolvedValue(staleSettings);
  vi.spyOn(api, "ai").mockRejectedValue(
    new Error("No AI query is expected for Removed code"),
  );
  vi.spyOn(api, "command").mockResolvedValue({});
  vi.spyOn(api, "enablePlugin").mockResolvedValue({
    ...installed,
    state: "enabled",
    switch: "on",
  });
  vi.spyOn(api, "disablePlugin").mockResolvedValue({
    ...installed,
    state: "disabled",
    switch: "off",
  });
  vi.spyOn(api, "deletePluginData").mockResolvedValue();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  history.replaceState(null, "", "/");
});

it("waits for catalog eligibility and never requests Removed or unknown settings", async () => {
  let resolve!: (value: ReturnType<typeof catalog>) => void;
  vi.mocked(api.catalog).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const view = renderPage(`plugins/${removed.id}`);
  expect(screen.getByText("Loading plugin settings…")).toBeTruthy();
  expect(api.pluginSettings).not.toHaveBeenCalled();
  await act(async () => resolve(catalog([removed])));
  expect(
    await screen.findByRole("heading", { name: removed.name }),
  ).toBeTruthy();
  expect(api.pluginSettings).not.toHaveBeenCalled();
  expect(api.ai).not.toHaveBeenCalled();
  view.rerender(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <SettingsPage section="plugins/unknown-id" />
      </ToastProvider>
    </QueryClientProvider>,
  );
  expect(
    await screen.findByRole("heading", { name: "Plugin unavailable" }),
  ).toBeTruthy();
  expect(api.pluginSettings).not.toHaveBeenCalled();
});

it("retains historical facts and count while hiding cached settings, AI and commands", async () => {
  const stale = {
    ...removed,
    pinned_by_env: 1 as const,
    contributes: {
      commands: [
        { id: "old-command", title: "Old command", where: ["palette"] },
      ],
    },
  };
  client.setQueryData(["catalog"], catalog([stale]));
  client.setQueryData(["plugin-settings", removed.id], staleSettings);
  renderPage(`plugins/${removed.id}`);
  expect(await screen.findByText("Set in the environment · Off")).toBeTruthy();
  expect(screen.getByText(/Operator-installed/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Access" })).toBeTruthy();
  expect(screen.getByText("Reads your notes")).toBeTruthy();
  expect(screen.getByText(/plugin_removed/)).toBeTruthy();
  expect(screen.getByText(/9 records · 250 bytes/)).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Old setting" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "AI" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Run" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Old command" })).toBeNull();
  expect(api.pluginSettings).not.toHaveBeenCalled();
  expect(api.ai).not.toHaveBeenCalled();
  expect(api.command).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Delete this plugin’s data…" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Delete Retained demo’s data?",
  });
  expect(within(dialog).getByText(/Its notes stay/)).toBeTruthy();
  expect(api.deletePluginData).not.toHaveBeenCalled();
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Delete 9 records" }),
  );
  await waitFor(() =>
    expect(api.deletePluginData).toHaveBeenCalledWith(removed.id),
  );
});

it.each([undefined, false, null, "true"])(
  "does not offer Removed cleanup without strict true metadata (%s)",
  async (flag) => {
    vi.mocked(api.catalog).mockResolvedValue(
      catalog([{ ...removed, can_delete_data: flag as boolean }]),
    );
    renderPage(`plugins/${removed.id}`);
    expect(
      await screen.findByRole("heading", { name: removed.name }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Delete this plugin’s data…" }),
    ).toBeNull();
    expect(api.deletePluginData).not.toHaveBeenCalled();
  },
);

it("labels actual origin without guessing from IDs and shows uncategorized Removed cards", async () => {
  const missingCategory = {
    ...removed,
    category: undefined as unknown as string,
  };
  vi.mocked(api.catalog).mockResolvedValue(
    catalog([
      {
        ...installed,
        id: "built-fixture",
        name: "Bundled fixture",
        origin: "bundled",
      },
      installed,
      missingCategory,
    ]),
  );
  renderPage("plugins");
  expect(await screen.findByText("Removed · Off")).toBeTruthy();
  expect(screen.queryByText(/Built-in/)).toBeNull();
  expect(screen.getByText(/^Origin unknown · /)).toBeTruthy();
  expect(
    screen.getByText("Operator-installed · Plugin code is no longer installed"),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: removed.name }).getAttribute("href"),
  ).toBe(`/settings/plugins/${removed.id}`);
  expect(screen.getByRole("link", { name: "Bundled fixture" })).toBeTruthy();
  expect(
    screen.queryByRole("switch", { name: `Enable ${removed.name}` }),
  ).toBeNull();
});

it("keeps legacy installed permission approval and settings behavior", async () => {
  vi.mocked(api.catalog).mockResolvedValue(catalog([installed]));
  renderPage("plugins");
  fireEvent.click(await screen.findByRole("switch", { name: "Enable Tasks" }));
  expect(api.enablePlugin).not.toHaveBeenCalled();
  const dialog = await screen.findByRole("dialog", { name: "Turn on Tasks?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Turn on" }));
  await waitFor(() =>
    expect(api.enablePlugin).toHaveBeenCalledWith(
      "tasks",
      installed.permissions,
    ),
  );
});

it("drops a pending enable dialog when its catalog record becomes Removed", async () => {
  vi.mocked(api.catalog).mockResolvedValue(catalog([installed]));
  renderPage("plugins");
  fireEvent.click(await screen.findByRole("switch", { name: "Enable Tasks" }));
  expect(
    await screen.findByRole("dialog", { name: "Turn on Tasks?" }),
  ).toBeTruthy();
  publish([
    {
      ...removed,
      id: installed.id,
      name: installed.name,
      category: installed.category,
    },
  ]);
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Turn on Tasks?" })).toBeNull(),
  );
  expect(screen.queryByRole("switch", { name: "Enable Tasks" })).toBeNull();
  expect(api.enablePlugin).not.toHaveBeenCalled();
});

it("refuses Undo once a disabled plugin becomes Removed", async () => {
  vi.mocked(api.catalog).mockResolvedValue(
    catalog([{ ...installed, state: "enabled", switch: "on" }]),
  );
  renderPage("plugins");
  fireEvent.click(await screen.findByRole("switch", { name: "Enable Tasks" }));
  await waitFor(() => expect(api.disablePlugin).toHaveBeenCalledWith("tasks"));
  publish([{ ...installed, state: "disabled", switch: "off" }]);
  expect(await screen.findByText("Tasks is off")).toBeTruthy();
  const undo = screen.getByRole("button", { name: "Undo" });
  publish([
    {
      ...removed,
      id: installed.id,
      name: installed.name,
      category: installed.category,
    },
  ]);
  fireEvent.click(undo);
  expect(
    await screen.findByText(
      "That plugin switch is unavailable. Review its current permissions.",
    ),
  ).toBeTruthy();
  expect(api.enablePlugin).not.toHaveBeenCalled();
});

it("retires a previously open cleanup confirmation when metadata forbids it", async () => {
  client.setQueryData(["catalog"], catalog([removed]));
  renderPage(`plugins/${removed.id}`);
  fireEvent.click(
    await screen.findByRole("button", { name: "Delete this plugin’s data…" }),
  );
  expect(
    await screen.findByRole("dialog", { name: "Delete Retained demo’s data?" }),
  ).toBeTruthy();
  publish([{ ...removed, can_delete_data: false }]);
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Delete Retained demo’s data?" }),
    ).toBeNull(),
  );
  expect(api.deletePluginData).not.toHaveBeenCalled();
});

it("keeps installed legacy detail settings and cleanup available", async () => {
  vi.mocked(api.catalog).mockResolvedValue(catalog([installed]));
  renderPage("plugins/tasks");
  expect(await screen.findByDisplayValue("Synthetic old value")).toBeTruthy();
  expect(api.pluginSettings).toHaveBeenCalledWith("tasks");
  expect(screen.getByRole("switch", { name: "Enable Tasks" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Delete this plugin’s data…" }),
  ).toBeTruthy();
  expect(screen.getByText(/Origin unknown/)).toBeTruthy();
});

it("does not offer Undo for an actual toggle receipt that remains On", async () => {
  vi.mocked(api.catalog).mockResolvedValue(
    catalog([{ ...installed, state: "enabled", switch: "on" }]),
  );
  vi.mocked(api.disablePlugin).mockResolvedValue({
    ...installed,
    state: "enabled",
    switch: "on",
    plugins_rev: 8,
  });
  renderPage("plugins");
  fireEvent.click(await screen.findByRole("switch", { name: "Enable Tasks" }));
  await waitFor(() => expect(api.disablePlugin).toHaveBeenCalledWith("tasks"));
  publish([{ ...installed, state: "disabled", switch: "off" }]);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(api.enablePlugin).not.toHaveBeenCalled();
});

it.each([
  ["grants were cleared", { granted: [] }],
  [
    "permissions changed",
    {
      permissions: [...installed.permissions, "ai.chat"],
      granted: installed.permissions,
    },
  ],
])(
  "does not restore unknown permission grants through Undo after %s",
  async (_, change) => {
    vi.mocked(api.catalog).mockResolvedValue(
      catalog([
        {
          ...installed,
          state: "enabled",
          switch: "on",
          granted: installed.permissions,
        },
      ]),
    );
    renderPage("plugins");
    fireEvent.click(
      await screen.findByRole("switch", { name: "Enable Tasks" }),
    );
    await waitFor(() =>
      expect(api.disablePlugin).toHaveBeenCalledWith("tasks"),
    );
    publish([
      {
        ...installed,
        state: "disabled",
        switch: "off",
        granted: installed.permissions,
      },
    ]);
    const undo = await screen.findByRole("button", { name: "Undo" });
    publish([{ ...installed, state: "disabled", switch: "off", ...change }]);
    fireEvent.click(undo);
    expect(
      await screen.findByText(
        "That plugin switch is unavailable. Review its current permissions.",
      ),
    ).toBeTruthy();
    expect(api.enablePlugin).not.toHaveBeenCalled();
  },
);

it("Undo turns a plugin back on while its grants still stand", async () => {
  vi.mocked(api.catalog).mockResolvedValue(
    catalog([
      {
        ...installed,
        state: "enabled",
        switch: "on",
        granted: installed.permissions,
      },
    ]),
  );
  renderPage("plugins");
  fireEvent.click(await screen.findByRole("switch", { name: "Enable Tasks" }));
  await waitFor(() => expect(api.disablePlugin).toHaveBeenCalledWith("tasks"));
  publish([
    {
      ...installed,
      state: "disabled",
      switch: "off",
      granted: installed.permissions,
    },
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(api.enablePlugin).toHaveBeenCalledWith(
      "tasks",
      installed.permissions,
    ),
  );
});

it("does not expose stale Removed view or MCP arrangement actions", async () => {
  const stale = {
    ...removed,
    contributes: {
      views: [
        { id: "old-view", title: "Old view", filter: { open_tasks: true } },
      ],
      mcp_tools: [{ name: "old-tool", description: "Synthetic old tool" }],
    },
  };
  vi.mocked(api.catalog).mockResolvedValue(catalog([stale]));
  renderPage("plugins");
  expect(await screen.findByText("Removed · Off")).toBeTruthy();
  expect(
    screen.queryByRole("checkbox", { name: "Show Old view in the rail" }),
  ).toBeNull();
  expect(screen.queryByText("Expose", { exact: false })).toBeNull();
});

function capturedClick(button: HTMLElement): () => void {
  // Invoke the actual already-rendered callback even after React removes its stale control.
  const key = Object.keys(button).find((name) =>
    name.startsWith("__reactProps$"),
  );
  if (!key) throw new Error("Rendered React callback is unavailable");
  const props = (button as unknown as Record<string, { onClick: () => void }>)[
    key
  ];
  return props.onClick;
}

it("explicit permission approval still grants a replacement intentionally", async () => {
  vi.mocked(api.catalog).mockResolvedValue(
    catalog([{ ...installed, granted: [], can_enable: true }]),
  );
  renderPage("plugins");
  fireEvent.click(await screen.findByRole("switch", { name: "Enable Tasks" }));
  const dialog = await screen.findByRole("dialog", { name: "Turn on Tasks?" });
  expect(within(dialog).getByText("Read your notes")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Turn on" }));
  await waitFor(() =>
    expect(api.enablePlugin).toHaveBeenCalledWith(
      "tasks",
      installed.permissions,
    ),
  );
});

it.each([undefined, null, -1, 1.5, NaN, Infinity, "9"])(
  "refuses a malformed cleanup count (%s)",
  async (count) => {
    vi.mocked(api.catalog).mockResolvedValue(
      catalog([{ ...removed, data_count: count as number }]),
    );
    renderPage(`plugins/${removed.id}`);
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete this plugin’s data…" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Delete Retained demo’s data?",
    });
    const confirm = within(dialog).getByRole("button", {
      name: "Delete … records",
    });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirm);
    expect(api.deletePluginData).not.toHaveBeenCalled();
  },
);

it("refuses a captured cleanup callback after the current count becomes malformed", async () => {
  client.setQueryData(["catalog"], catalog([removed]));
  renderPage(`plugins/${removed.id}`);
  fireEvent.click(
    await screen.findByRole("button", { name: "Delete this plugin’s data…" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Delete Retained demo’s data?",
  });
  const confirm = capturedClick(
    within(dialog).getByRole("button", { name: "Delete 9 records" }),
  );
  publish([{ ...removed, data_count: null as unknown as number }]);
  act(() => confirm());
  expect(await within(dialog).findByRole("alert")).toBeTruthy();
  expect(api.deletePluginData).not.toHaveBeenCalled();
});

it("opens Review from a manual label check with a legacy enabled manifest", async () => {
  const plugin: Plugin = {
    ...installed,
    id: "label-gardener",
    name: "Label gardener",
    origin: "bundled",
    source_kind: "bundled",
    permissions: ["suggest", "schedule"],
    state: "enabled",
    switch: "on",
    has_settings: true,
    contributes: {
      commands: [
        {
          id: "review-now",
          title: "Review labels",
          where: ["palette", "slash"],
        },
      ],
    },
  };
  vi.mocked(api.catalog).mockResolvedValue(catalog([plugin]));
  vi.spyOn(api, "manifest").mockResolvedValue({
    ui: 1,
    plugins_rev: 7,
    plugins: [{ ...plugin, origin: undefined, source_kind: undefined }],
  });
  vi.mocked(api.command).mockResolvedValue({
    type: "text",
    text: "No new label changes to review.",
  });
  renderPage("plugins/label-gardener");
  fireEvent.click(await screen.findByRole("button", { name: "Review labels" }));
  const message = await screen.findByText("No new label changes to review.");
  const result = message.closest("section");
  expect(result).not.toBeNull();
  expect(
    within(result!)
      .getByRole("link", { name: "Open Review" })
      .getAttribute("href"),
  ).toBe("/review");
  expect(api.command).toHaveBeenCalledWith("label-gardener", "review-now", {});
});

it("filters disabled plugins by description without changing any switch", async () => {
  const examples = Array.from({ length: 25 }, (_, i) => ({
    ...installed,
    id: "synthetic-" + i,
    name: "Tool " + i,
    description: i === 13 ? "Combine your thoughts" : "Review a note",
    origin: "operator" as const,
  }));
  vi.mocked(api.catalog).mockResolvedValue(catalog(examples));
  renderPage("plugins");
  const find = await screen.findByRole("searchbox", {
    name: "Find plugins by name or description",
  });
  await screen.findByText("Tool 13");
  fireEvent.change(find, { target: { value: "  COMBINE " } });
  expect(screen.getByText("Tool 13")).toBeTruthy();
  expect(screen.queryByText("Tool 14")).toBeNull();
  fireEvent.change(find, { target: { value: "" } });
  expect(screen.getByText("Tool 14")).toBeTruthy();
  expect(api.enablePlugin).not.toHaveBeenCalled();
});

it("combines multi-word discovery with scope and state filters without toggling anything", async () => {
  vi.mocked(api.catalog).mockResolvedValue(
    catalog([
      removed,
      {
        ...installed,
        id: "voice-recorder",
        name: "Café",
        kind: "device",
        origin: "operator",
      },
    ]),
  );
  renderPage("plugins");
  await screen.findByText("Café");
  const find = screen.getByRole("searchbox", {
    name: "Find plugins by name or description",
  });
  fireEvent.change(find, { target: { value: "recorder cafe" } });
  expect(screen.queryByText("Retained demo")).toBeNull();
  fireEvent.click(screen.getByText("Filters"));
  fireEvent.change(screen.getByLabelText("Plugin type"), {
    target: { value: "device" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Off 1" }));
  expect(screen.getByText("Café")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "On 0" }));
  expect(screen.getByText("No matching plugins.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getByText("Retained demo")).toBeTruthy();
  expect(api.enablePlugin).not.toHaveBeenCalled();
});

it.each(["decision-journal", "label-suggestions"])(
  "starts the %s page with its name",
  async (id) => {
    vi.mocked(api.catalog).mockResolvedValue(
      catalog([{ ...installed, id, name: "Named", origin: "bundled" }]),
    );
    renderPage(`plugins/${id}`);
    await screen.findByRole("heading", { level: 1, name: /./ });
    const page = document.querySelector("section")!;
    await waitFor(() =>
      expect(page.querySelector("h1,h2,input")?.tagName).toBe("H1"),
    );
  },
);

it("keeps the settings form, its focus and later edits through a save", async () => {
  vi.mocked(api.catalog).mockResolvedValue(catalog([installed]));
  let stored = "Synthetic old value";
  vi.mocked(api.pluginSettings).mockImplementation(async () => {
    await new Promise((settle) => setTimeout(settle, 10));
    return { ...staleSettings, values: { legacy_value: stored } };
  });
  let finish!: () => void;
  const save = vi.spyOn(api, "savePluginSettings").mockImplementation(
    (_, values) =>
      new Promise((resolve) => {
        finish = () => {
          stored = String(values.legacy_value).trim();
          resolve(undefined);
        };
      }),
  );
  renderPage(`plugins/${installed.id}`);
  const field = await screen.findByLabelText<HTMLInputElement>("Old setting");
  const button = screen.getByRole("button", { name: "Save settings" });
  fireEvent.change(field, { target: { value: "new " } });
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  // Browsers drop the focus of a button that gets disabled; jsdom does not.
  button.blur();
  await act(async () => finish());
  expect(await screen.findByText("Settings saved.")).toBeTruthy();
  expect(document.activeElement).toBe(button);
  // The refetch brings what the server kept, into the same field.
  await waitFor(() => expect(field.value).toBe("new"));
  expect(field.isConnected).toBe(true);

  fireEvent.change(field, { target: { value: "newer" } });
  await waitFor(() => expect(screen.queryByText("Settings saved.")).toBeNull());
  stored = "from another device";
  await act(() => client.invalidateQueries({ queryKey: ["plugin-settings"] }));
  expect(field.value).toBe("newer");

  save.mockRejectedValue(new Error("Refused"));
  fireEvent.click(button);
  const alert = await screen.findByText("Refused");
  expect(
    alert.compareDocumentPosition(
      screen.getByRole("heading", { name: "Activity" }),
    ) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("shows settings changed elsewhere in a form nobody is editing", async () => {
  vi.mocked(api.catalog).mockResolvedValue(catalog([installed]));
  renderPage(`plugins/${installed.id}`);
  const field = await screen.findByLabelText<HTMLInputElement>("Old setting");
  vi.mocked(api.pluginSettings).mockResolvedValue({
    ...staleSettings,
    values: { legacy_value: "from another device" },
  });
  await act(() => client.invalidateQueries({ queryKey: ["plugin-settings"] }));
  await waitFor(() => expect(field.value).toBe("from another device"));
});

it("keeps the plugin filters in the address, through a plugin page and back", async () => {
  vi.mocked(api.catalog).mockResolvedValue(
    catalog([
      { ...installed, state: "waiting", switch: "on" },
      { ...installed, id: "other", name: "Other" },
    ]),
  );
  history.replaceState({ spuntoDepth: 3 }, "", "/settings/plugins");
  const list = renderPage("plugins");
  fireEvent.click(
    await screen.findByRole("button", { name: "Needs attention 1" }),
  );
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "tasks" },
  });
  expect(history.state).toEqual({ spuntoDepth: 3 });
  const open = screen.getByRole("link", { name: /^Tasks/ });
  expect(open.getAttribute("href")).toBe(
    "/settings/plugins/tasks?state=attention&q=tasks",
  );
  fireEvent.click(open);
  list.unmount();
  const page = renderPage("plugins/tasks");
  const heading = await screen.findByRole("heading", { level: 1 });
  fireEvent.click(
    within(heading.closest("section")!).getByRole("link", { name: /Plugins$/ }),
  );
  page.unmount();
  renderPage("plugins");
  expect(
    screen
      .getByRole("button", { name: "Needs attention 1" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(screen.queryByRole("link", { name: /^Other/ })).toBeNull();
  expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("tasks");
});

it("names the AI models and their hosts in the reader's language", async () => {
  const route = (host: string) => ({
    profile: "p",
    host,
    model: "fixture",
    leaves_network: false,
  });
  const plugin = (embed: string): Plugin => ({
    ...installed,
    permissions: ["ai.chat", "ai.embed"],
    ai_destinations: { chat: route("one.test"), embed: route(embed) },
  });
  vi.mocked(api.catalog).mockResolvedValue(catalog([plugin("one.test")]));
  await setLanguage("it");
  try {
    renderPage("plugins");
    expect(
      await screen.findByText(/^Chat fixture · .*fixture su one\.test/),
    ).toBeTruthy();
    publish([plugin("two.test")]);
    const summary = await screen.findByText(
      /^Chat fixture su one\.test · .*fixture su two\.test/,
    );
    expect(summary.textContent).not.toContain(" at ");
  } finally {
    await act(() => setLanguage("en"));
  }
});
