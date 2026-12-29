import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  act,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SettingsPage } from "../src/features/Settings";
import { api } from "../src/lib/api";
import * as auth from "../src/lib/query";
import { draftStorageKey } from "../src/lib/drafts";
import type { Preferences } from "../src/lib/types";

const initial: Preferences = {
  theme: "salvia",
  plugin_order: ["tasks"],
  hidden_views: ["tasks/tasks"],
  hidden_mcp_tools: [],
  owner_display_name: "",
};
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  localStorage.clear();
  for (const client of clients.splice(0)) client.clear();
  vi.restoreAllMocks();
});
function fixture(settings = initial, hosted = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(client);
  client.setQueryData(["session"], {
    owner_id: "fixture-owner",
    credential_id: "fixture-session",
  });
  vi.spyOn(auth, "currentOwner").mockReturnValue("fixture-owner");
  vi.spyOn(auth, "useHosted").mockReturnValue(hosted);
  vi.spyOn(api, "settings").mockResolvedValue(settings);
  const view = () => (
    <QueryClientProvider client={client}>
      <SettingsPage section="profile" />
    </QueryClientProvider>
  );
  return { client, view };
}

it("saves and clears a private optional display name without replacing other preferences", async () => {
  const { client, view } = fixture();
  let stored = initial;
  const save = vi
    .spyOn(api, "saveSettings")
    .mockImplementation(async (patch) => {
      stored = { ...stored, ...patch };
      return stored;
    });
  const first = render(view());
  const user = userEvent.setup();
  const input = await screen.findByRole("textbox", {
    name: "Display name (optional)",
  });
  await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false));
  expect(
    screen.getByRole("link", { name: "Profile" }).getAttribute("href"),
  ).toBe("/settings/profile");
  expect(
    screen.getByRole("link", { name: "Account settings" }).getAttribute("href"),
  ).toBe("/settings/account");
  const name = 'Élodie 李 <img src=x onerror="alert(1)">';
  await user.type(input, `  ${name}  `);
  await user.click(screen.getByRole("button", { name: "Save profile" }));
  await screen.findByText("Profile saved.");
  expect(save).toHaveBeenCalledWith({ owner_display_name: name });
  expect(client.getQueryData(["settings"])).toEqual({
    ...initial,
    owner_display_name: name,
  });
  expect((input as HTMLInputElement).value).toBe(name);
  expect(document.querySelector("img")).toBeNull();
  first.unmount();
  render(view());
  const restored = screen.getByRole("textbox", {
    name: "Display name (optional)",
  });
  expect((restored as HTMLInputElement).value).toBe(name);
  await user.clear(restored);
  await user.click(screen.getByRole("button", { name: "Save profile" }));
  await waitFor(() =>
    expect(save).toHaveBeenLastCalledWith({ owner_display_name: "" }),
  );
  await waitFor(() => expect(stored).toEqual(initial));
});

it("keeps unsaved typing across a settings refresh and reports a failed save", async () => {
  const { client, view } = fixture();
  vi.spyOn(api, "saveSettings").mockRejectedValue(
    new Error("The profile could not be saved."),
  );
  render(view());
  const input = await screen.findByRole("textbox", {
    name: "Display name (optional)",
  });
  await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false));
  const user = userEvent.setup();
  await user.type(input, "New name");
  act(() => {
    client.setQueryData(["settings"], {
      ...initial,
      owner_display_name: "Remote name",
    });
  });
  expect((input as HTMLInputElement).value).toBe("New name");
  await user.click(screen.getByRole("button", { name: "Save profile" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The profile could not be saved.",
  );
  expect(screen.queryByText("Profile saved.")).toBeNull();
  expect((input as HTMLInputElement).value).toBe("New name");
  expect(client.getQueryData(["settings"])).toEqual({
    ...initial,
    owner_display_name: "Remote name",
  });
  expect(input.getAttribute("maxlength")).toBe("80");
});

it.each([null, "different-owner", "fixture-owner"])(
  "does not restore private profile cache after authority changes to %s during save",
  async (nextOwner) => {
    const { client, view } = fixture();
    let resolve!: (value: Preferences) => void;
    vi.spyOn(api, "saveSettings").mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    render(view());
    const input = await screen.findByRole("textbox", {
      name: "Display name (optional)",
    });
    await waitFor(() =>
      expect((input as HTMLInputElement).disabled).toBe(false),
    );
    const user = userEvent.setup();
    await user.type(input, "Private fixture");
    await user.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledTimes(1));
    vi.mocked(auth.currentOwner).mockReturnValue(nextOwner);
    client.clear();
    if (nextOwner)
      client.setQueryData(["session"], {
        owner_id: nextOwner,
        credential_id: "different-session",
      });
    await act(async () => {
      resolve({ ...initial, owner_display_name: "Private fixture" });
    });
    expect(client.getQueryData(["settings"])).toBeUndefined();
  },
);

it("shows a load failure without offering to overwrite an unknown profile", async () => {
  const { view } = fixture();
  vi.mocked(api.settings).mockRejectedValue(
    new Error("Could not load settings."),
  );
  render(view());
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Could not load settings.",
  );
  expect(
    (screen.getByRole("button", { name: "Save profile" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

it("offers the password, not an unused display name, on a single-owner server", async () => {
  const { client } = fixture(initial, false);
  client.setQueryData(["session"], {
    owner_id: "fixture-owner",
    credential_id: "fixture-session",
    password_managed: false,
  });
  const showGuide = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <SettingsPage section="profile" onShowGuide={showGuide} />
    </QueryClientProvider>,
  );
  expect(screen.queryByRole("textbox", { name: /Display name/ })).toBeNull();
  expect(screen.queryByRole("link", { name: "Spaces" })).toBeNull();
  expect(screen.getByLabelText(/New password/)).toBeTruthy();
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Show guide" }));
  // The click names its button, so focus returns there (WebKit leaves a clicked button unfocused).
  expect(showGuide).toHaveBeenCalledExactlyOnceWith(
    screen.getByRole("button", { name: "Show guide" }),
  );
});

it("signs out at once without drafts and warns before erasing unsent notes", async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const { view } = fixture();
  const logout = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(auth, "useAuth").mockReturnValue({
    logout,
  } as unknown as ReturnType<typeof auth.useAuth>);
  const first = render(view());
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  expect(logout).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();

  first.unmount();
  logout.mockClear();
  localStorage.setItem(
    draftStorageKey("fixture-owner", "new"),
    JSON.stringify({ body: "Half a thought", revision: 1 }),
  );
  localStorage.setItem(
    draftStorageKey("fixture-owner", "note-1"),
    JSON.stringify({ body: "   ", revision: 1 }),
  );
  // A capture saved offline waits in the composer's outbox until the server has it.
  localStorage.setItem(
    draftStorageKey("fixture-owner", "composer"),
    JSON.stringify({
      body: "",
      revision: 2,
      outbox: [
        {
          body: "Saved offline",
          revision: 1,
          key: "00000000-0000-4000-8000-000000000001",
        },
      ],
    }),
  );
  render(view());
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  const dialog = await screen.findByRole("dialog", { name: "Sign out?" });
  expect(dialog.textContent).toContain(
    "2 unsent notes on this browser will be erased.",
  );
  await user.click(screen.getByRole("button", { name: "Review unsent notes" }));
  expect(screen.getByText("Half a thought")).toBeTruthy();
  expect(screen.getByText("Saved offline")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(logout).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  await user.click(
    await screen.findByRole("button", { name: "Sign out and erase" }),
  );
  expect(logout).toHaveBeenCalledTimes(1);
});

it("retries a superseded edit and its latest text in one sign-out review", async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const { view } = fixture();
  const key = draftStorageKey("fixture-owner", "note-1");
  const pending = {
    body: "first",
    noteId: "note-1",
    version: 1,
    revision: 1,
    key: "00000000-0000-4000-8000-000000000001",
  };
  localStorage.setItem(
    key,
    JSON.stringify({
      body: "latest",
      noteId: "note-1",
      version: 1,
      revision: 2,
      pending,
      submitted: true,
    }),
  );
  const save = vi
    .spyOn(api, "updateNote")
    .mockImplementation(
      async (id, body, version) =>
        ({ id, body, version: version + 1 }) as never,
    );
  render(view());
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  await user.click(
    await screen.findByRole("button", { name: "Review unsent notes" }),
  );
  await user.click(await screen.findByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(save.mock.calls.map((call) => call.slice(1, 3))).toEqual([
      ["first", 1],
      ["latest", 2],
    ]),
  );
  expect(localStorage.getItem(key)).toBeNull();
});

it("catches a mistyped owner password before it signs every session out", async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  const { client, view } = fixture(initial, false);
  client.setQueryData(["session"], {
    owner_id: "fixture-owner",
    credential_id: "fixture-session",
    password_managed: false,
  });
  const change = vi
    .spyOn(api, "changePassword")
    .mockReturnValue(new Promise(() => {}));
  render(view());
  const user = userEvent.setup();
  const password = screen.getByLabelText<HTMLInputElement>(/New password/);
  const repeated = screen.getByLabelText<HTMLInputElement>(
    "Confirm new password",
  );
  await user.type(password, "a long fixture phrase");
  await user.type(repeated, "a long fixture phrasr");
  const submit = screen.getByRole("button", { name: /^Change password/ });
  await user.click(submit);
  expect(screen.getByRole("alert").textContent).toBe(
    "The passwords do not match.",
  );
  expect(document.activeElement).toBe(repeated);
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Show password" }));
  expect([password.type, repeated.type]).toEqual(["text", "text"]);
  await user.type(repeated, "{Backspace}e");
  await user.click(submit);
  const dialog = await screen.findByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: /^Change password/ }),
  );
  expect(change).toHaveBeenCalledExactlyOnceWith("a long fixture phrase");
});
