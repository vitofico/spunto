import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api, request } from "../src/lib/api";
import {
  currentOwner,
  currentSession,
  queryClient,
  startSSO,
  switchWorkspace,
  useAuth,
  useOwner,
} from "../src/lib/query";
import {
  sessionIdentity,
  setRequestIdentity,
  workspaceHeaders,
} from "../src/lib/identity";
import { useDraftEditor } from "../src/lib/editor";
import {
  carryRotatedDrafts,
  draftStorageKey,
  eraseOwnerDrafts,
} from "../src/lib/drafts";
import { ShareNote, SpacesPanel } from "../src/features/Collaboration";
import NotificationsPage from "../src/pages/Notifications";
import { FollowSpace, NotificationLink } from "../src/features/Notifications";
import SharedNotesPage from "../src/pages/SharedNotes";
import NotePage from "../src/pages/Note";
import { Palette } from "../src/components/core/Palette";
import { NoteCard } from "../src/components/core/NoteCard";
import type {
  AccessGrant,
  Note,
  Session,
  SharedNote,
  Workspace,
} from "../src/lib/types";
const ownerSession: Session = {
  owner_id: "alice",
  user_id: "alice",
  workspace_id: "personal-alice",
  workspace_role: "owner",
  credential_id: "credential-a",
  auth_method: "oidc",
};
const note = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Shared fixture",
  body: "original",
  version: 1,
  created_at: "2026-10-18T12:00:00Z",
  source: {},
  suggestions: [],
  annotations: [],
} as unknown as Note;
function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
function IdentityHarness({ children }: { children?: ReactNode }) {
  useAuth();
  const owner = useOwner();
  return owner ? <div key={owner}>{children}</div> : null;
}
function seed(session = ownerSession) {
  vi.spyOn(api, "notifications").mockResolvedValue({
    notifications: [],
    following: false,
    followable: false,
  });
  queryClient.setQueryData(["meta"], { setup_pending: false });
  queryClient.setQueryData(["session"], session);
  vi.spyOn(api, "meta").mockResolvedValue({ setup_pending: false } as Awaited<
    ReturnType<typeof api.meta>
  >);
  vi.spyOn(api, "session").mockImplementation(async () => {
    const workspace =
      workspaceHeaders().get("X-Spunto-Workspace") ?? session.workspace_id;
    return {
      ...session,
      workspace_id: workspace,
      workspace_role: workspace === "team" ? "viewer" : session.workspace_role,
    };
  });
  vi.spyOn(api, "workspaceSession").mockImplementation(async (id) => ({
    ...session,
    workspace_id: id,
    workspace_role: "viewer",
  }));
}
beforeEach(() => {
  startSSO();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  queryClient.clear();
  setRequestIdentity(null);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  setRequestIdentity(null);
  vi.restoreAllMocks();
});
it("adds the current workspace to both generated and handwritten requests", async () => {
  setRequestIdentity(ownerSession);
  const calls: Headers[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    calls.push(
      input instanceof Request ? input.headers : new Headers(init?.headers),
    );
    return new Response(JSON.stringify(note));
  });
  await api.note(note.id);
  await request("/api/v1/shared-notes");
  expect(calls.map((headers) => headers.get("X-Spunto-Workspace"))).toEqual([
    "personal-alice",
    "personal-alice",
  ]);
  expect(
    calls.map((headers) => [
      headers.get("X-Spunto-Account"),
      headers.get("X-Spunto-Credential"),
    ]),
  ).toEqual([
    ["alice", "credential-a"],
    ["alice", "credential-a"],
  ]);
});
it("asserts the account on workspace-free private APIs and active session checks, and omits it for public auth or unbound hydration", async () => {
  setRequestIdentity(ownerSession);
  const calls: Headers[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    calls.push(new Headers(init?.headers));
    return new Response(JSON.stringify({}));
  });
  await api.accountSecurity();
  await api.session();
  await api.authOptions();
  await api.login("synthetic password", "alice");
  await api.register("alice", "synthetic password");
  setRequestIdentity(null);
  await api.workspaceSession("shared-space");
  expect(
    calls.map((headers) => [
      headers.get("X-Spunto-Account"),
      headers.get("X-Spunto-Credential"),
    ]),
  ).toEqual([
    ["alice", "credential-a"],
    ["alice", "credential-a"],
    [null, null],
    [null, null],
    [null, null],
    [null, null],
  ]);
  expect(calls[0].get("X-Spunto-Workspace")).toBeNull();
  expect(calls[5].get("X-Spunto-Workspace")).toBe("shared-space");
});
it("locks an unknown cookie actor in a shared space, clears private queries and preserves both accounts' drafts", async () => {
  startSSO();
  const bob: Session = {
    ...ownerSession,
    owner_id: "bob",
    user_id: "bob",
    workspace_id: "team",
    credential_id: "bob-cookie",
  };
  seed(bob);
  const { result } = renderHook(
    () => {
      useOwner();
      return useAuth();
    },
    { wrapper: Wrapper },
  );
  await waitFor(() => expect(currentSession()).toEqual(bob));
  const aliceDraft = draftStorageKey(
    sessionIdentity({ ...ownerSession, workspace_id: "team" }),
    "compose",
  );
  const bobDraft = draftStorageKey(sessionIdentity(bob), "compose");
  localStorage.setItem(aliceDraft, "alice pending work");
  localStorage.setItem(bobDraft, "bob pending work");
  queryClient.setQueryData(["notes"], { private: "bob data" });
  let asserted: Headers | undefined;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    asserted = new Headers(init?.headers);
    return new Response(JSON.stringify({ code: "identity_changed" }), {
      status: 409,
    });
  });
  await act(async () => {
    await api
      .saveAccountPassword({
        new_password: "synthetic passphrase",
        current_password: "synthetic previous",
      })
      .catch((error) =>
        expect(error).toMatchObject({ code: "identity_changed" }),
      );
  });
  expect(asserted?.get("X-Spunto-Account")).toBe("bob");
  expect(asserted?.get("X-Spunto-Credential")).toBe("bob-cookie");
  expect(currentSession()).toBeNull();
  expect(queryClient.getQueryData(["notes"])).toBeUndefined();
  expect(localStorage.getItem(aliceDraft)).toBe("alice pending work");
  expect(localStorage.getItem(bobDraft)).toBe("bob pending work");
  expect(localStorage.getItem("spunto:signed-out")).toBe("identity-changed");
  await waitFor(() => expect(result.current.status).toBe("anonymous"));
  startSSO();
});
it("preserves a mounted editor's pending draft when another tab publishes an identity fence", async () => {
  seed();
  const { result } = renderHook(
    () => {
      const auth = useAuth();
      const editor = useDraftEditor({ draftKey: "compose" });
      return { auth, editor };
    },
    { wrapper: Wrapper },
  );
  await waitFor(() => expect(currentSession()).toEqual(ownerSession));
  act(() => result.current.editor.setBody("pending private capture"));
  const key = draftStorageKey(sessionIdentity(ownerSession), "compose");
  await act(async () => {
    localStorage.setItem("spunto:signed-out", "identity-changed");
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "spunto:signed-out",
        newValue: "identity-changed",
      }),
    );
  });
  await waitFor(() => expect(result.current.auth.status).toBe("anonymous"));
  expect(currentSession()).toBeNull();
  expect(localStorage.getItem(key)).toContain("pending private capture");
  expect(localStorage.getItem("spunto:signed-out")).toBe("identity-changed");
  startSSO();
});
it.each(["raw", "generated"])(
  "rejects a late %s response after workspace switch, including a stale 401",
  async (kind) => {
    setRequestIdentity(ownerSession);
    let complete!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const pending = (
      kind === "raw" ? request("/api/v1/shared-notes") : api.note(note.id)
    ).catch((error: unknown) => error);
    setRequestIdentity({ ...ownerSession, workspace_id: "shared-team" });
    queryClient.setQueryData(["session"], ownerSession);
    complete(
      new Response(JSON.stringify({ code: "unauthenticated" }), {
        status: 401,
      }),
    );
    expect(await pending).toMatchObject({ code: "identity_changed" });
    expect(queryClient.getQueryData(["session"])).toEqual(ownerSession);
  },
);
it("fences drafts by account, workspace and credential, clears cached data, and settles an old save acknowledgement only in storage", async () => {
  seed();
  let complete!: (value: Note) => void;
  vi.spyOn(api, "updateNote").mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const { result } = renderHook(
    () => {
      useAuth();
      return useDraftEditor({ note, draftKey: "note:" + note.id });
    },
    { wrapper: Wrapper },
  );
  await waitFor(() =>
    expect(currentOwner()).toBe(sessionIdentity(ownerSession)),
  );
  act(() => result.current.setBody("private draft"));
  let saving!: Promise<Note | undefined>;
  act(() => {
    saving = result.current.save();
  });
  queryClient.setQueryData(["notes"], { secret: true });
  await act(async () => {
    await switchWorkspace({
      id: "team",
      name: "Team",
      personal: false,
      role: "viewer",
    });
  });
  expect(queryClient.getQueryData(["notes"])).toBeUndefined();
  expect(currentOwner()).toBe(
    sessionIdentity({ ...ownerSession, workspace_id: "team" }),
  );
  expect(result.current.body).toBe("original");
  await act(async () => {
    complete({ ...note, body: "private draft", version: 2 });
    await saving;
  });
  expect(result.current.body).toBe("original");
  // The server holds exactly the text sent, so the old space keeps no stale draft to replay.
  expect(
    localStorage.getItem(
      draftStorageKey(sessionIdentity(ownerSession), "note:" + note.id),
    ),
  ).toBeNull();
  expect(
    sessionIdentity({ ...ownerSession, credential_id: "credential-b" }),
  ).not.toBe(sessionIdentity(ownerSession));
  expect(sessionIdentity({ ...ownerSession, user_id: "bob" })).not.toBe(
    sessionIdentity(ownerSession),
  );
});
it("keeps automatic session loading paused while a rotated cookie refresh validates the selected space", async () => {
  startSSO();
  const selected = { ...ownerSession, workspace_id: "selected-space" };
  seed(selected);
  const { result } = renderHook(
    () => {
      useOwner();
      return useAuth();
    },
    { wrapper: Wrapper },
  );
  await waitFor(() => expect(currentSession()).toEqual(selected));
  const rotated: Session = {
    ...selected,
    credential_id: "rotated-cookie",
    auth_method: "password",
  };
  vi.mocked(api.session).mockImplementation(async () => ({
    ...rotated,
    workspace_id:
      workspaceHeaders().get("X-Spunto-Workspace") ?? "personal-alice",
  }));
  vi.mocked(api.session).mockClear();
  let complete!: (value: Session) => void;
  vi.mocked(api.workspaceSession).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  let pending!: Promise<void>;
  await act(async () => {
    pending = result.current.refresh();
  });
  await waitFor(() =>
    expect(api.workspaceSession).toHaveBeenCalledWith("selected-space"),
  );
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: ["meta"] });
  });
  expect(result.current.status).toBe("loading");
  expect(currentSession()).toBeNull();
  expect(api.session).not.toHaveBeenCalled();
  await act(async () => {
    complete(rotated);
    await pending;
  });
  await waitFor(() => expect(currentSession()).toEqual(rotated));
  expect(result.current.status).toBe("authenticated");
});
it("restores mounted pending capture text and the exact idempotency payload after verified cookie rotation", async () => {
  seed();
  let acknowledge!: (value: Note) => void;
  vi.spyOn(api, "createNote").mockImplementation(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const { result } = renderHook(
    () => ({
      auth: useAuth(),
      editor: useDraftEditor({ draftKey: "compose" }),
    }),
    { wrapper: Wrapper },
  );
  await waitFor(() => expect(currentSession()).toEqual(ownerSession));
  act(() => result.current.editor.setBody("submitted capture"));
  let saving!: Promise<Note | undefined>;
  act(() => {
    saving = result.current.editor.save();
  });
  act(() => result.current.editor.setBody("typing after submission"));
  const beforeKey = draftStorageKey(sessionIdentity(ownerSession), "compose");
  const before = localStorage.getItem(beforeKey);
  expect(JSON.parse(before!).outbox[0].body).toBe("submitted capture");
  const rotated: Session = {
    ...ownerSession,
    credential_id: "rotated-cookie",
    auth_method: "password",
  };
  vi.mocked(api.workspaceSession).mockResolvedValue(rotated);
  vi.mocked(api.session).mockResolvedValue(rotated);
  await act(async () => {
    await result.current.auth.refresh();
  });
  const afterKey = draftStorageKey(sessionIdentity(rotated), "compose");
  expect(localStorage.getItem(afterKey)).toBe(before);
  expect(
    sessionStorage.getItem(
      "spunto:workspace:" +
        JSON.stringify([rotated.user_id, rotated.credential_id]),
    ),
  ).toBe(rotated.workspace_id);
  expect(result.current.editor.body).toBe("typing after submission");
  expect(result.current.editor.submitted).toBe(true);
  await act(async () => {
    acknowledge({ ...note, body: "submitted capture" });
    await saving;
  });
  expect(localStorage.getItem(afterKey)).toBe(before);
  expect(result.current.editor.body).toBe("typing after submission");
});
it("never overwrites a distinct rotation draft or carries drafts into another account or space", () => {
  const before = sessionIdentity(ownerSession);
  const rotated = sessionIdentity({
    ...ownerSession,
    credential_id: "rotated",
  });
  const oldKey = draftStorageKey(before, "compose");
  const newKey = draftStorageKey(rotated, "compose");
  localStorage.setItem(oldKey, "original pending work");
  localStorage.setItem(newKey, "different pending work");
  expect(() => carryRotatedDrafts(localStorage, before, rotated)).toThrow();
  expect(localStorage.getItem(oldKey)).toBe("original pending work");
  expect(localStorage.getItem(newKey)).toBe("different pending work");
  for (const target of [
    sessionIdentity({ ...ownerSession, user_id: "bob" }),
    sessionIdentity({ ...ownerSession, workspace_id: "other-space" }),
  ]) {
    expect(() => carryRotatedDrafts(localStorage, before, target)).toThrow();
    expect(localStorage.getItem(draftStorageKey(target, "compose"))).toBeNull();
  }
});
it("keeps a failed draft handoff fenced even if the rotated session is forcibly refetched", async () => {
  seed();
  const { result } = renderHook(
    () => ({
      auth: useAuth(),
      editor: useDraftEditor({ draftKey: "compose" }),
    }),
    { wrapper: Wrapper },
  );
  await waitFor(() => expect(currentSession()).toEqual(ownerSession));
  act(() => result.current.editor.setBody("earlier pending capture"));
  const oldKey = draftStorageKey(sessionIdentity(ownerSession), "compose");
  const original = localStorage.getItem(oldKey);
  const rotated: Session = {
    ...ownerSession,
    credential_id: "rotated-cookie",
    auth_method: "password",
  };
  const newKey = draftStorageKey(sessionIdentity(rotated), "compose");
  const distinct = JSON.stringify({
    body: "different existing draft",
    revision: 1,
  });
  localStorage.setItem(newKey, distinct);
  vi.mocked(api.workspaceSession).mockResolvedValue(rotated);
  vi.mocked(api.session).mockResolvedValue(rotated);
  await act(async () => {
    await expect(result.current.auth.refresh()).rejects.toMatchObject({
      code: "draft_recovery_required",
    });
  });
  expect(localStorage.getItem("spunto:signed-out")).toBe("identity-changed");
  await act(async () => {
    await queryClient.fetchQuery({
      queryKey: ["session"],
      queryFn: api.session,
      staleTime: 0,
    });
    window.dispatchEvent(new Event("focus"));
  });
  await waitFor(() => expect(result.current.auth.status).toBe("anonymous"));
  expect(result.current.auth.error).toMatchObject({
    code: "draft_recovery_required",
  });
  expect(currentSession()).toBeNull();
  expect(localStorage.getItem(oldKey)).toBe(original);
  expect(localStorage.getItem(newKey)).toBe(distinct);
  startSSO();
});
it.each(["storage", "logout"])(
  "does not undo %s sign-out while a cookie refresh is delayed",
  async (kind) => {
    startSSO();
    seed();
    const { result } = renderHook(
      () => {
        useOwner();
        return useAuth();
      },
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(currentSession()).toEqual(ownerSession));
    let complete!: (value: Session) => void;
    vi.mocked(api.workspaceSession).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    vi.spyOn(api, "logout").mockResolvedValue(undefined);
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current.refresh().catch((error) => error);
    });
    await waitFor(() => expect(api.workspaceSession).toHaveBeenCalledOnce());
    expect(currentOwner()).toBeNull();
    await act(async () => {
      if (kind === "storage")
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: "spunto:signed-out",
            newValue: "1",
          }),
        );
      else await result.current.logout();
    });
    let outcome: unknown;
    await act(async () => {
      complete({ ...ownerSession, credential_id: "late-cookie" });
      outcome = await pending;
    });
    expect(outcome).toMatchObject({ code: "identity_changed" });
    expect(currentOwner()).toBeNull();
    expect(currentSession()).toBeNull();
    expect(queryClient.getQueryData(["session"])).toBeNull();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    startSSO();
  },
);
it("adds and revokes a note grant by exact email, without an account directory", async () => {
  seed();
  vi.spyOn(api, "noteShares").mockResolvedValue({
    shares: [
      {
        user_id: "bob",
        email: "bob@example.test",
        display_name: "Bob",
        role: "viewer",
      },
    ],
  });
  const add = vi.spyOn(api, "shareNote").mockResolvedValue(undefined);
  const remove = vi.spyOn(api, "unshareNote").mockResolvedValue(undefined);
  render(
    <IdentityHarness>
      <ShareNote id={note.id} title={note.title} />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Share" }));
  fireEvent.change(screen.getByLabelText("Username or verified email"), {
    target: { value: "bob@example.test" },
  });
  fireEvent.change(screen.getByLabelText("Access"), {
    target: { value: "editor" },
  });
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Give access" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Give access" }));
  await waitFor(() =>
    expect(add).toHaveBeenCalledWith(note.id, "bob@example.test", "editor"),
  );
  const revoke = screen.getByRole("button", {
    name: "Remove access for bob@example.test",
  }) as HTMLButtonElement;
  await waitFor(() => expect(revoke.disabled).toBe(false));
  const ask = async () => {
    fireEvent.click(revoke);
    return within(
      await screen.findByRole("dialog", {
        name: "Remove access for bob@example.test",
      }),
    );
  };
  let confirm = await ask();
  expect(confirm.getByText(/^Bob will lose.*“Shared fixture”/)).toBeTruthy();
  fireEvent.click(confirm.getByRole("button", { name: "Cancel" }));
  expect(remove).not.toHaveBeenCalled();
  vi.mocked(api.noteShares).mockResolvedValue({ shares: [] });
  confirm = await ask();
  fireEvent.click(confirm.getByRole("button", { name: "Remove access" }));
  await waitFor(() => expect(remove).toHaveBeenCalledWith(note.id, "bob"));
  const empty = await screen.findByText("Not shared with anyone yet.");
  await waitFor(() =>
    expect(document.activeElement?.contains(empty)).toBe(true),
  );
  expect(document.activeElement).not.toBe(document.body);
});
it("tells loading from empty, shows a role while it is saved and restores it on failure", async () => {
  seed();
  let load!: (value: { shares: AccessGrant[] }) => void;
  const people = ["bob", "carol"].map((id) => ({
    user_id: id,
    username: id,
    role: "viewer" as const,
  })) as AccessGrant[];
  const shares = vi
    .spyOn(api, "noteShares")
    .mockImplementationOnce(() => new Promise((resolve) => (load = resolve)))
    .mockResolvedValue({ shares: people });
  let fail!: (error: Error) => void;
  vi.spyOn(api, "changeNoteShareRole").mockImplementation(
    () => new Promise((_, reject) => (fail = reject)),
  );
  vi.spyOn(api, "unshareNote").mockResolvedValue(undefined);
  render(
    <IdentityHarness>
      <ShareNote id={note.id} />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Share" }));
  expect(screen.getByText("Loading access…")).toBeTruthy();
  expect(screen.queryByText("Not shared with anyone yet.")).toBeNull();
  await act(async () => load({ shares: people }));
  const role = (await screen.findByLabelText(
    "Access for bob",
  )) as HTMLSelectElement;
  fireEvent.change(role, { target: { value: "editor" } });
  await waitFor(() => expect(role.disabled).toBe(true));
  expect(role.value).toBe("editor");
  await act(async () => fail(new Error("Role refused")));
  await screen.findByText("Role refused");
  await waitFor(() => expect(role.value).toBe("viewer"));
  shares.mockResolvedValue({ shares: [people[1]] });
  fireEvent.click(
    screen.getByRole("button", { name: "Remove access for bob" }),
  );
  fireEvent.click(
    within(
      await screen.findByRole("dialog", { name: "Remove access for bob" }),
    ).getByRole("button", { name: "Remove access" }),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Remove access for carol" }),
    ),
  );
});
it("explains why an expiry in the past can't be granted", async () => {
  seed();
  vi.spyOn(api, "noteShares").mockResolvedValue({ shares: [] });
  render(
    <IdentityHarness>
      <ShareNote id={note.id} />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Share" }));
  const expiry = screen.getByLabelText(/Access expires/);
  fireEvent.change(expiry, { target: { value: "2020-01-02T10:30" } });
  const reason = screen.getByText(/This time has passed/);
  expect(expiry.getAttribute("aria-invalid")).toBe("true");
  expect(expiry.getAttribute("aria-describedby")).toBe(reason.id);
  fireEvent.change(expiry, { target: { value: "2099-01-02T10:30" } });
  expect(screen.queryByText(/This time has passed/)).toBeNull();
  expect(expiry.getAttribute("aria-invalid")).toBeNull();
});
it("keeps a new shared space open for member setup", async () => {
  seed();
  window.history.replaceState(null, "", "/settings/spaces");
  const personal: Workspace = {
    id: "personal-alice",
    name: "Personal",
    personal: true,
    role: "owner",
  };
  const newSpace: Workspace = {
    id: "new-space",
    name: "Workshop",
    personal: false,
    role: "owner",
  };
  const workspaces = [personal];
  vi.spyOn(api, "workspaces").mockImplementation(async () => ({
    workspaces: [...workspaces],
    active_workspace_id: currentSession()!.workspace_id!,
  }));
  const create = vi
    .spyOn(api, "createWorkspace")
    .mockImplementation(async () => {
      workspaces.push(newSpace);
      return newSpace;
    });
  vi.mocked(api.workspaceSession).mockResolvedValue({
    ...ownerSession,
    workspace_id: newSpace.id,
  });
  const members = vi
    .spyOn(api, "workspaceMembers")
    .mockResolvedValue({ members: [] });
  render(
    <IdentityHarness>
      <SpacesPanel />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  fireEvent.change(await screen.findByLabelText("Space name"), {
    target: { value: newSpace.name },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create shared space" }));
  await screen.findByLabelText("Username or verified email");
  expect(create).toHaveBeenCalledWith(newSpace.name);
  expect(members).toHaveBeenCalledWith(newSpace.id);
  expect(window.location.pathname).toBe("/settings/spaces");
  expect(
    (screen.getByLabelText("Current space") as HTMLSelectElement).value,
  ).toBe(newSpace.id);
  expect(
    screen.getByRole("link", { name: "All notes" }).getAttribute("href"),
  ).toBe("/");
});
it.each(["note", "workspace"])(
  "changes an existing %s grant by account ID",
  async (kind) => {
    seed({ ...ownerSession, workspace_id: "studio" });
    vi.spyOn(api, "workspaces").mockResolvedValue({
      workspaces: [
        { id: "studio", name: "Studio", personal: false, role: "owner" },
      ],
      active_workspace_id: "studio",
    });
    const recipient: AccessGrant = {
      user_id: "bob-account",
      username: "bob.local",
      email: null,
      display_name: "Bob",
      role: "viewer",
    };
    const owner: AccessGrant = {
      user_id: "alice",
      username: "alice",
      email: null,
      display_name: "Alice",
      role: "owner",
    };
    vi.spyOn(api, "workspaceMembers").mockImplementation(async () => ({
      members: [owner, { ...recipient }],
    }));
    vi.spyOn(api, "noteShares").mockImplementation(async () => ({
      shares: [{ ...recipient }],
    }));
    const edit = vi
      .spyOn(
        api,
        kind === "note" ? "changeNoteShareRole" : "changeWorkspaceMemberRole",
      )
      .mockImplementation(async (_id, _userId, role) => {
        recipient.role = role;
      });
    render(
      <IdentityHarness>
        {kind === "note" ? <ShareNote id={note.id} /> : <SpacesPanel />}
      </IdentityHarness>,
      { wrapper: Wrapper },
    );
    if (kind === "note")
      fireEvent.click(await screen.findByRole("button", { name: "Share" }));
    const access = (await screen.findByLabelText(
      "Access for bob.local",
    )) as HTMLSelectElement;
    expect(access.value).toBe("viewer");
    expect(screen.queryByLabelText("Access for alice")).toBeNull();
    fireEvent.change(access, { target: { value: "editor" } });
    await waitFor(() => expect(access.value).toBe("editor"));
    expect(edit).toHaveBeenCalledWith(
      kind === "note" ? note.id : "studio",
      recipient.user_id,
      "editor",
    );
  },
);
it("gives viewers read-only note surfaces and no member-management controls", async () => {
  seed({ ...ownerSession, workspace_id: "team", workspace_role: "viewer" });
  vi.spyOn(api, "note").mockResolvedValue(note);
  vi.spyOn(api, "workspaces").mockResolvedValue({
    workspaces: [{ id: "team", name: "Team", personal: false, role: "viewer" }],
    active_workspace_id: "team",
  });
  vi.spyOn(api, "workspaceMembers").mockResolvedValue({
    members: [
      {
        user_id: "alice",
        email: "alice@example.test",
        display_name: "Alice",
        role: "owner",
      },
      {
        user_id: "bob",
        email: "bob@example.test",
        display_name: "Bob",
        role: "viewer",
      },
    ],
  });
  render(
    <IdentityHarness>
      <NotePage id={note.id} />
      <NoteCard note={note} />
      <ShareNote id={note.id} />
      <SpacesPanel />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  await screen.findByText("Can view");
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Pin" })).toBeNull();
  expect(screen.queryByLabelText("Username or verified email")).toBeNull();
  expect(screen.queryByLabelText("Access for bob@example.test")).toBeNull();
  // Leaving needs a space to return to.
  expect(screen.queryByRole("button", { name: "Leave space" })).toBeNull();
});
it("lets a member leave a space after confirming, and returns to their own", async () => {
  window.history.replaceState(null, "", "/settings/spaces");
  seed({ ...ownerSession, workspace_id: "team", workspace_role: "viewer" });
  vi.spyOn(api, "workspaces").mockResolvedValue({
    workspaces: [
      {
        id: "personal-alice",
        name: "Personal",
        personal: true,
        role: "owner",
      },
      { id: "team", name: "Team", personal: false, role: "viewer" },
    ],
    active_workspace_id: "team",
  });
  vi.spyOn(api, "workspaceMembers").mockResolvedValue({ members: [] });
  const remove = vi
    .spyOn(api, "removeWorkspaceMember")
    .mockResolvedValue(undefined);
  render(
    <IdentityHarness>
      <SpacesPanel />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  const leave = () => screen.getByRole("button", { name: "Leave space" });
  fireEvent.click(await screen.findByRole("button", { name: "Leave space" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("You will lose access to Team");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(leave());
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Leave space",
    }),
  );
  await waitFor(() => expect(window.location.pathname).toBe("/"));
  expect(remove).toHaveBeenCalledExactlyOnceWith("team", "alice");
  expect(currentSession()?.workspace_id).toBe("personal-alice");
});
it("lets a recipient remove a shared note from their own list", async () => {
  window.history.replaceState(null, "", "/shared/n/" + note.id);
  seed();
  vi.spyOn(api, "sharedNote").mockResolvedValue({
    ...note,
    share_role: "viewer",
    workspace_id: "team",
    shared_by: "Bob",
  } as SharedNote);
  const leave = vi.spyOn(api, "leaveSharedNote").mockResolvedValue(undefined);
  render(
    <IdentityHarness>
      <SharedNotesPage id={note.id} />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Remove from my notes" }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Bob keeps it");
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Remove from my notes" }),
  );
  await waitFor(() => expect(window.location.pathname).toBe("/shared"));
  expect(leave).toHaveBeenCalledExactlyOnceWith(note.id, "team");
});
it.each(["note", "workspace"])(
  "grants %s access to an existing local username without requiring an email",
  async (kind) => {
    seed({ ...ownerSession, workspace_id: "team" });
    vi.spyOn(api, "workspaces").mockResolvedValue({
      workspaces: [
        { id: "team", name: "Team", personal: false, role: "owner" },
      ],
      active_workspace_id: "team",
    });
    vi.spyOn(api, "workspaceMembers").mockResolvedValue({ members: [] });
    vi.spyOn(api, "noteShares").mockResolvedValue({
      shares: [
        {
          user_id: "local-account",
          username: "bob.local",
          email: null,
          display_name: "",
          role: "viewer",
        },
      ],
    });
    const add = vi
      .spyOn(api, kind === "note" ? "shareNote" : "addWorkspaceMember")
      .mockResolvedValue(undefined);
    render(
      <IdentityHarness>
        {kind === "note" ? <ShareNote id={note.id} /> : <SpacesPanel />}
      </IdentityHarness>,
      { wrapper: Wrapper },
    );
    if (kind === "note") {
      fireEvent.click(await screen.findByRole("button", { name: "Share" }));
      expect(
        await screen.findByRole("button", {
          name: "Remove access for bob.local",
        }),
      ).toBeTruthy();
    }
    fireEvent.change(
      await screen.findByLabelText("Username or verified email"),
      {
        target: { value: "bob.local" },
      },
    );
    if (kind === "workspace")
      expect(
        screen
          .getByText(/bob.local can read all notes in Team/)
          .getAttribute("role"),
      ).toBe("status");
    fireEvent.click(
      screen.getByRole("button", {
        name: kind === "note" ? "Give access" : "Add to space",
      }),
    );
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        kind === "note" ? note.id : "team",
        "bob.local",
        "viewer",
      ),
    );
  },
);
it.each(["note", "workspace"])(
  "sends a single exact username or verified email selector for %s grants",
  async (kind) => {
    const bodies: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 204 });
    });
    const grant = kind === "note" ? api.shareNote : api.addWorkspaceMember;
    await grant("source", "  Bob.Local  ", "editor");
    await grant("source", "bob@example.test", "viewer");
    await grant("source", "Kelvin", "viewer");
    expect(bodies).toEqual([
      { username: "Bob.Local", role: "editor" },
      { email: "bob@example.test", role: "viewer" },
      { username: "Kelvin", role: "viewer" },
    ]);
  },
);
it("uses only the dedicated shared-note API and shows conflict review for editors", async () => {
  seed();
  const shared = {
    ...note,
    share_role: "editor",
    workspace_id: "someone-elses-space",
    shared_by: "Bob",
  } as SharedNote;
  vi.spyOn(api, "sharedNote").mockResolvedValue(shared);
  const { ApiError } = await import("../src/lib/errors");
  const update = vi
    .spyOn(api, "updateSharedNote")
    .mockRejectedValue(
      new ApiError(
        409,
        "version_conflict",
        "00000000-0000-4000-8000-000000000002",
      ),
    );
  const regular = vi.spyOn(api, "updateNote");
  render(
    <IdentityHarness>
      <SharedNotesPage id={note.id} />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const textbox = await screen.findByRole("textbox", { name: "Note text" });
  fireEvent.change(textbox, { target: { value: "my edit" } });
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await screen.findByRole("heading", { name: "Review conflicting edits" });
  expect(update).toHaveBeenCalledWith(
    note.id,
    "my edit",
    1,
    "someone-elses-space",
    expect.any(String),
  );
  expect(regular).not.toHaveBeenCalled();
  expect((textbox as HTMLTextAreaElement).value).toBe("my edit");
});
it("never constructs an editor for a viewer note grant", async () => {
  seed();
  vi.spyOn(api, "sharedNote").mockResolvedValue({
    ...note,
    share_role: "viewer",
    workspace_id: "other",
    shared_by: "Bob",
  } as SharedNote);
  const update = vi.spyOn(api, "updateSharedNote");
  render(
    <IdentityHarness>
      <SharedNotesPage id={note.id} />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  await screen.findByText("Shared by Bob · Can view");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(update).not.toHaveBeenCalled();
});

it("stops a regular editor when the current membership becomes viewer", async () => {
  seed();
  const update = vi.spyOn(api, "updateNote").mockResolvedValue(note);
  const { result } = renderHook(
    () => {
      useAuth();
      return useDraftEditor({ note, draftKey: "downgrade" });
    },
    { wrapper: Wrapper },
  );
  await waitFor(() =>
    expect(currentOwner()).toBe(sessionIdentity(ownerSession)),
  );
  act(() => result.current.setBody("unsaved before downgrade"));
  await act(async () => {
    queryClient.setQueryData(["session"], {
      ...ownerSession,
      workspace_role: "viewer",
    });
  });
  await waitFor(() => expect(currentSession()?.workspace_role).toBe("viewer"));
  expect(update).not.toHaveBeenCalled();
  await act(async () => {
    await result.current.save();
  });
  expect(update).not.toHaveBeenCalled();
});

it("rejects a workspace switch when server membership was revoked", async () => {
  seed();
  const { ApiError } = await import("../src/lib/errors");
  vi.mocked(api.workspaceSession).mockRejectedValue(
    new ApiError(403, "forbidden"),
  );
  render(<IdentityHarness />, { wrapper: Wrapper });
  await waitFor(() =>
    expect(currentOwner()).toBe(sessionIdentity(ownerSession)),
  );
  await act(async () => {
    await expect(
      switchWorkspace({
        id: "revoked",
        name: "Revoked",
        personal: false,
        role: "owner",
      }),
    ).rejects.toMatchObject({ status: 403 });
  });
  expect(currentSession()?.workspace_id).toBe(ownerSession.workspace_id);
  expect(currentSession()?.workspace_role).toBe("owner");
});
it("explicit sign-out erases every credential and workspace draft for this account only", () => {
  const scopes = [
    ownerSession,
    { ...ownerSession, workspace_id: "team" },
    { ...ownerSession, credential_id: "old-credential" },
  ];
  for (const session of scopes)
    localStorage.setItem(
      draftStorageKey(sessionIdentity(session), "capture"),
      "private",
    );
  const other = draftStorageKey(
    sessionIdentity({ ...ownerSession, user_id: "bob" }),
    "capture",
  );
  localStorage.setItem(other, "bob draft");
  eraseOwnerDrafts(localStorage, sessionIdentity(ownerSession));
  for (const session of scopes)
    expect(
      localStorage.getItem(
        draftStorageKey(sessionIdentity(session), "capture"),
      ),
    ).toBeNull();
  expect(localStorage.getItem(other)).toBe("bob draft");
});

it("palette Edit opens the note editor when Share is also available", async () => {
  seed();
  vi.spyOn(api, "note").mockResolvedValue(note);
  vi.spyOn(api, "labels").mockResolvedValue({ labels: [], total: 0 });
  vi.spyOn(api, "manifest").mockResolvedValue({
    ui: 1,
    plugins_rev: 0,
    plugins: [],
  } as Awaited<ReturnType<typeof api.manifest>>);
  vi.spyOn(api, "history").mockResolvedValue([]);
  vi.spyOn(api, "search").mockResolvedValue({
    hits: [],
    next_cursor: null,
    semantic: "off",
  });
  render(
    <IdentityHarness>
      <NotePage id={note.id} />
      <Palette noteId={note.id} onClose={() => {}} />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  await screen.findByRole("button", { name: "Share" });
  fireEvent.click(screen.getByRole("option", { name: /^Edit note/ }));
  await screen.findByLabelText("Edit note");
  expect(screen.queryByRole("dialog", { name: "Share this note" })).toBeNull();
});

it("keeps duplicate shared note IDs separate in links, cache, drafts and writes", async () => {
  seed();
  const alpha = {
    ...note,
    title: "Alpha grant",
    body: "Alpha body",
    share_role: "editor",
    workspace_id: "alpha",
    shared_by: "Alice",
  } as SharedNote;
  const beta = {
    ...alpha,
    title: "Beta grant",
    body: "Beta body",
    workspace_id: "beta",
    shared_by: "Bob",
  };
  vi.spyOn(api, "sharedNotes").mockResolvedValue({ notes: [alpha, beta] });
  const get = vi
    .spyOn(api, "sharedNote")
    .mockImplementation(async (_id, workspace) =>
      workspace === "beta" ? beta : alpha,
    );
  const update = vi
    .spyOn(api, "updateSharedNote")
    .mockImplementation(async (_id, body, version, workspace) => ({
      ...(workspace === "beta" ? beta : alpha),
      body,
      version: version + 1,
    }));
  for (const grant of [alpha, beta]) {
    localStorage.setItem(
      draftStorageKey(
        sessionIdentity(ownerSession),
        `shared-note:${grant.workspace_id}:${note.id}`,
      ),
      JSON.stringify({
        body: `${grant.workspace_id} retained draft`,
        revision: 1,
        noteId: note.id,
        version: 1,
      }),
    );
  }
  const view = render(
    <IdentityHarness>
      <SharedNotesPage />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  expect(
    (await screen.findByRole("link", { name: "Alpha grant" })).getAttribute(
      "href",
    ),
  ).toBe(`/shared/n/${note.id}?workspace_id=alpha`);
  expect(
    screen.getByRole("link", { name: "Beta grant" }).getAttribute("href"),
  ).toBe(`/shared/n/${note.id}?workspace_id=beta`);
  act(() =>
    window.history.replaceState(
      null,
      "",
      `/shared/n/${note.id}?workspace_id=alpha`,
    ),
  );
  view.rerender(
    <IdentityHarness>
      <SharedNotesPage id={note.id} />
    </IdentityHarness>,
  );
  await waitFor(() =>
    expect(
      (screen.getByLabelText("Note text") as HTMLTextAreaElement).value,
    ).toBe("alpha retained draft"),
  );
  fireEvent.change(screen.getByLabelText("Note text"), {
    target: { value: "Alpha edit" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      note.id,
      "Alpha edit",
      1,
      "alpha",
      expect.any(String),
    ),
  );
  act(() =>
    window.history.replaceState(
      null,
      "",
      `/shared/n/${note.id}?workspace_id=beta`,
    ),
  );
  await waitFor(() =>
    expect(
      (screen.getByLabelText("Note text") as HTMLTextAreaElement).value,
    ).toBe("beta retained draft"),
  );
  fireEvent.change(screen.getByLabelText("Note text"), {
    target: { value: "Beta edit" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      note.id,
      "Beta edit",
      1,
      "beta",
      expect.any(String),
    ),
  );
  expect(get).toHaveBeenCalledWith(note.id, "alpha");
  expect(get).toHaveBeenCalledWith(note.id, "beta");
  expect(
    queryClient.getQueryData(["shared-note", "alpha", note.id]),
  ).toBeTruthy();
  expect(
    queryClient.getQueryData(["shared-note", "beta", note.id]),
  ).toBeTruthy();
});

it("previews recipient, role and the exact note grant scope before granting access", async () => {
  seed();
  vi.spyOn(api, "noteShares").mockResolvedValue({ shares: [] });
  const share = vi.spyOn(api, "shareNote").mockResolvedValue({ shares: [] });
  render(<ShareNote id={note.id} />, { wrapper: Wrapper });
  fireEvent.click(await screen.findByRole("button", { name: "Share" }));
  const input = await screen.findByLabelText("Username or verified email");
  fireEvent.change(input, { target: { value: "reader@example.org" } });
  expect(
    await screen.findByText(
      "reader@example.org can read this note and its linked attachments.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(
      /Other grants or space membership may also provide access/,
    ),
  ).toBeTruthy();
  expect(screen.getByText(/not revision history, linked notes/)).toBeTruthy();
  expect(share).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Access"), {
    target: { value: "editor" },
  });
  expect(
    screen.getByText(/reader@example.org can read and edit this note/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Give access" }));
  await waitFor(() =>
    expect(share).toHaveBeenCalledWith(note.id, "reader@example.org", "editor"),
  );
});

it.each(["note_shared", "note_created", "space_joined"] as const)(
  "opens a %s notification in its original workspace",
  async (kind) => {
    seed();
    const event = {
      id: "event",
      kind,
      workspace_name: "Team",
      workspace_id: "team",
      note_id: kind === "space_joined" ? null : "same-id",
      created_at: 1700000000000,
      read: false,
    };
    vi.mocked(api.notifications).mockImplementation(async () => ({
      notifications: [{ ...event }],
      followable: false,
      following: false,
    }));
    const read = vi
      .spyOn(api, "readNotification")
      .mockImplementation(async () => {
        event.read = true;
      });
    render(
      <IdentityHarness>
        <NotificationLink close={() => {}} />
        <NotificationsPage />
      </IdentityHarness>,
      { wrapper: Wrapper },
    );
    await screen.findByRole("link", { name: "Notifications (1 unread)" });
    fireEvent.click(
      screen.getByRole("button", {
        name:
          kind === "note_shared"
            ? "A note was shared with you"
            : kind === "note_created"
              ? "New note in Team"
              : "You were added to Team",
      }),
    );
    await waitFor(() => expect(read).toHaveBeenCalledWith("event"));
    if (kind === "note_shared") {
      await waitFor(() =>
        expect(window.location.pathname + window.location.search).toBe(
          "/shared/n/same-id?workspace_id=team",
        ),
      );
      expect(api.workspaceSession).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(currentSession()?.workspace_id).toBe("team"));
      expect(window.location.pathname).toBe(
        kind === "note_created" ? "/n/same-id" : "/",
      );
    }
  },
);

it("persists a viewer's subscription to the current shared space", async () => {
  seed({ ...ownerSession, workspace_id: "team", workspace_role: "viewer" });
  let following = false;
  vi.mocked(api.notifications).mockImplementation(async () => ({
    notifications: [],
    followable: true,
    following,
  }));
  const follow = vi
    .spyOn(api, "followSpace")
    .mockImplementation(async (value) => {
      following = value;
      return { following };
    });
  render(
    <IdentityHarness>
      <FollowSpace />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  const control = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: "Notify me about new notes in this space",
  });
  await waitFor(() => expect(control.disabled).toBe(false));
  expect(control.checked).toBe(false);
  fireEvent.click(control);
  await waitFor(() => expect(control.checked).toBe(true));
  fireEvent.click(control);
  await waitFor(() => expect(control.checked).toBe(false));
  expect(follow.mock.calls.map(([value]) => value)).toEqual([true, false]);
});

it("pages shared summaries without rendering all shared bodies", async () => {
  seed();
  const first = {
    ...note,
    title: "First shared",
    body: "Do not render this full body",
    workspace_id: "alpha",
    shared_by: "Alice",
    share_role: "viewer",
  } as SharedNote;
  const list = vi
    .spyOn(api, "sharedNotes")
    .mockImplementation(async (cursor) =>
      cursor
        ? {
            notes: [{ ...first, id: "second", title: "Older shared" }],
            next_cursor: null,
          }
        : { notes: [first], next_cursor: "older" },
    );
  render(
    <IdentityHarness>
      <SharedNotesPage />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  await screen.findByRole("link", { name: "First shared" });
  expect(screen.queryByText(first.body)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Load more results" }));
  await screen.findByRole("link", { name: "Older shared" });
  expect(list).toHaveBeenLastCalledWith("older");
});
it("uses the complete unread count and discovers older notifications", async () => {
  seed();
  const event = {
    id: "older",
    kind: "note_shared",
    workspace_id: "alpha",
    workspace_name: "Alpha",
    note_id: note.id,
    created_at: Date.now(),
    read: false,
  };
  vi.mocked(api.notifications).mockImplementation(
    async (cursor) =>
      ({
        notifications: cursor ? [event] : [],
        unread_count: 52,
        next_cursor: cursor ? null : "older",
        followable: false,
        following: false,
      }) as never,
  );
  render(
    <IdentityHarness>
      <NotificationLink close={() => {}} />
      <NotificationsPage />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  await screen.findByText("52");
  fireEvent.click(
    await screen.findByRole("button", { name: "Load more results" }),
  );
  await screen.findByText("Unread");
  expect(api.notifications).toHaveBeenCalledWith("older");
});
it("grants a chosen local expiry as an explicit UTC instant", async () => {
  seed();
  vi.spyOn(api, "noteShares").mockResolvedValue({ shares: [] });
  const share = vi.spyOn(api, "shareNote").mockResolvedValue({});
  render(
    <IdentityHarness>
      <ShareNote id={note.id} />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Share" }));
  fireEvent.change(screen.getByLabelText("Username or verified email"), {
    target: { value: "bob" },
  });
  fireEvent.change(screen.getByLabelText(/Access expires/), {
    target: { value: "2099-01-02T10:30" },
  });
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "Give access" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "Give access" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Give access" }));
  await waitFor(() =>
    expect(share).toHaveBeenCalledWith(
      note.id,
      "bob",
      "viewer",
      new Date("2099-01-02T10:30").toISOString(),
    ),
  );
});

it("reviews direct outgoing grants separately from space membership before revocation", async () => {
  seed();
  const { OutgoingShares } = await import("../src/features/OutgoingShares");
  vi.spyOn(api, "request").mockResolvedValue({
    grants: [
      {
        note_id: note.id,
        title: "Shared plan",
        user_id: "bob",
        username: "bob",
        role: "viewer",
        expires_at: "2099-01-02T10:30:00Z",
      },
      {
        note_id: note.id,
        title: "Shared plan",
        user_id: "zoe",
        username: "Zoé",
        role: "viewer",
        expires_at: null,
      },
    ],
    next_cursor: null,
  });
  const revoke = vi.spyOn(api, "unshareNote").mockResolvedValue({});
  render(
    <IdentityHarness>
      <OutgoingShares />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  const row = (await screen.findAllByRole("link", { name: "Shared plan" }))[0]!
    .parentElement!;
  expect(row.textContent).toMatch(/ · Expires .*2099/);
  const filter = screen.getByRole("searchbox");
  fireEvent.change(filter, { target: { value: "nobody" } });
  expect(screen.getByText("No loaded grant matches this filter.")).toBeTruthy();
  fireEvent.change(filter, { target: { value: "zoe" } });
  expect(
    screen
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Remove access · Shared plan · Zoé"]);
  fireEvent.change(filter, { target: { value: "" } });
  expect(
    screen.getByText(/does not remove access through space membership/),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Remove access · Shared plan · bob" }),
  );
  expect(revoke).not.toHaveBeenCalled();
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain(
    "bob will lose direct access to “Shared plan”.",
  );
  vi.mocked(api.request).mockResolvedValue({ grants: [], next_cursor: null });
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Remove access" }),
  );
  await waitFor(() => expect(revoke).toHaveBeenCalledWith(note.id, "bob"));
  expect(
    await screen.findByText(
      "You have not given anyone direct access to a note.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("searchbox")).toBeNull();
});

it("keeps a second recipient while the first grant completes and retains failed input", async () => {
  seed();
  vi.spyOn(api, "noteShares").mockResolvedValue({ shares: [] });
  let finish!: () => void;
  const add = vi
    .spyOn(api, "shareNote")
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    )
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValue(undefined);
  render(
    <IdentityHarness>
      <ShareNote id={note.id} />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Share" }));
  const recipient = screen.getByLabelText<HTMLInputElement>(
    "Username or verified email",
  );
  const role = screen.getByLabelText<HTMLSelectElement>("Access");
  const give = async () => {
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Give access",
    });
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
  };
  fireEvent.change(recipient, { target: { value: "first@example.test" } });
  fireEvent.change(role, { target: { value: "editor" } });
  await give();
  await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
  fireEvent.change(recipient, { target: { value: "next@example.test" } });
  await act(async () => finish());
  await screen.findByRole("button", { name: "Give access" });
  expect(recipient.value).toBe("next@example.test");
  await give();
  await waitFor(() => expect(add).toHaveBeenCalledTimes(2));
  await screen.findByRole("button", { name: "Give access" });
  expect(recipient.value).toBe("next@example.test");
  expect(role.value).toBe("editor");
  await give();
  await waitFor(() => expect(recipient.value).toBe(""));
  expect(role.value).toBe("viewer");
  expect(screen.getByRole("status").textContent).toContain("next@example.test");
});

it("filters loaded activity and marks a note read without navigating", async () => {
  seed();
  const event = {
    id: "new-activity",
    kind: "note_created" as const,
    workspace_name: "Team",
    workspace_id: "team",
    note_id: "sample",
    created_at: 1700000000000,
    read: false,
  };
  vi.mocked(api.notifications).mockImplementation(async () => ({
    notifications: [{ ...event, id: "earlier", read: true }, { ...event }],
    followable: false,
    following: false,
  }));
  const read = vi
    .spyOn(api, "readNotification")
    .mockImplementation(async () => {
      event.read = true;
    });
  render(
    <IdentityHarness>
      <NotificationsPage />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  fireEvent.click(await screen.findByText("Filter activity"));
  fireEvent.click(screen.getByLabelText("Unread first"));
  expect(
    within(screen.getAllByRole("listitem")[0]).getByText("Unread"),
  ).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Unread only"));
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /^Mark as read/ }));
  await screen.findByText("No matches in loaded activity.");
  expect(read).toHaveBeenCalledExactlyOnceWith(event.id);
  expect(api.workspaceSession).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

it("retries a failed page of outgoing shares without losing the first", async () => {
  seed();
  const { OutgoingShares } = await import("../src/features/OutgoingShares");
  const page = (title: string, next_cursor: string | null) => ({
    grants: [
      {
        note_id: title,
        title,
        user_id: "bob",
        username: "bob",
        role: "viewer",
      },
    ],
    next_cursor,
  });
  vi.spyOn(api, "request")
    .mockResolvedValueOnce(page("First plan", "more"))
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce(page("Second plan", null));
  render(
    <IdentityHarness>
      <OutgoingShares />
    </IdentityHarness>,
    { wrapper: Wrapper },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Load more results" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("link", { name: "Second plan" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "First plan" })).toBeTruthy();
});

it("claims no audience for a note before its space is known", async () => {
  seed();
  const { NoteAudience } = await import("../src/features/NoteAudience");
  let answer!: (value: Awaited<ReturnType<typeof api.workspaces>>) => void;
  vi.spyOn(api, "workspaces")
    .mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    )
    .mockRejectedValue(new Error("Connection lost"));
  const view = () =>
    render(
      <IdentityHarness>
        <NoteAudience />
      </IdentityHarness>,
      { wrapper: Wrapper },
    );
  const first = view();
  await waitFor(() => expect(api.workspaces).toHaveBeenCalled());
  expect(screen.queryByText(/Audience/)).toBeNull();
  await act(async () =>
    answer({
      workspaces: [
        { id: "personal-alice", name: "Alice", personal: true, role: "owner" },
      ],
      active_workspace_id: "personal-alice",
    }),
  );
  expect(await screen.findByText(/^Audience: you and any/)).toBeTruthy();
  first.unmount();
  queryClient.removeQueries({ queryKey: ["workspaces"] });
  view();
  expect(
    await screen.findByText("Who can read this note could not be loaded."),
  ).toBeTruthy();
});

it("says when the server did not confirm a sign-out and tries again", async () => {
  seed();
  const { ProfilePanel } = await import("../src/features/ProfilePanel");
  const { ToastProvider } = await import("../src/components/core/Toast");
  vi.spyOn(api, "settings").mockResolvedValue({} as never);
  const logout = vi
    .spyOn(api, "logout")
    .mockRejectedValueOnce(new Error("Offline"))
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue(undefined);
  render(
    <ToastProvider>
      <IdentityHarness>
        <ProfilePanel />
      </IdentityHarness>
    </ToastProvider>,
    { wrapper: Wrapper },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
  const warning = /did not confirm the sign-out/;
  await screen.findByText(warning);
  expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(logout).toHaveBeenCalledTimes(2));
  await act(async () => {});
  expect(screen.getByText(warning)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("This browser is signed out.")).toBeTruthy();
  expect(logout).toHaveBeenCalledTimes(3);
});

it("keeps owner-only settings away from members of a shared space", async () => {
  seed({ ...ownerSession, workspace_id: "team", workspace_role: "editor" });
  const { SettingsPage } = await import("../src/features/Settings");
  const settings = vi.spyOn(api, "settings");
  const credentials = vi.spyOn(api, "credentials");
  const status = vi.spyOn(api, "status");
  const tasks = {
    id: "tasks",
    name: "Tasks",
    description: "Collect tasks.",
    category: "organize",
    origin: "bundled",
    kind: "server",
    version: "1.0.0",
    permissions: ["suggest"],
    switch: "on",
    state: "enabled",
    has_settings: true,
    data_count: 2,
    contributes: {},
  };
  vi.spyOn(api, "catalog").mockResolvedValue({
    plugins: [tasks],
    plugins_rev: 1,
  } as never);
  vi.spyOn(api, "pluginSettings").mockResolvedValue({
    schema: {
      type: "object",
      properties: { heading: { type: "string", title: "Heading" } },
    },
    values: { heading: "Today" },
    secrets: {},
  } as never);
  const manages = "Only the space owner can manage this.";
  const page = (section: string) => (
    <IdentityHarness>
      <SettingsPage section={section} />
    </IdentityHarness>
  );
  const { rerender } = render(page("tokens"), { wrapper: Wrapper });
  expect(await screen.findByText(manages)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Access tokens" })).toBeTruthy();
  for (const name of ["Devices", "Access tokens", "Agents"])
    expect(screen.queryByRole("link", { name })).toBeNull();
  rerender(page("plugins"));
  expect(await screen.findByRole("link", { name: /^Tasks/ })).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
  rerender(page("plugins/tasks"));
  expect(
    (await screen.findByLabelText<HTMLInputElement>("Heading")).disabled,
  ).toBe(true);
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
  expect(screen.queryByRole("button", { name: /data/ })).toBeNull();
  rerender(page("profile"));
  expect(
    await screen.findByRole("link", { name: "Account settings" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save profile" })).toBeNull();
  rerender(page("data"));
  expect(
    await screen.findByRole("button", { name: "Export notes" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Empty trash" })).toBeNull();
  for (const request of [settings, credentials, status])
    expect(request).not.toHaveBeenCalled();
});
