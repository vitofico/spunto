import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import {
  currentSession,
  invalidateContent,
  invalidateContentSoon,
  queryClient,
  useApiQuery,
  useAuth,
  useLiveChanges,
} from "../src/lib/query";
import { useDraftEditor } from "../src/lib/editor";
import { NoteCard } from "../src/components/core/NoteCard";
import { ToastProvider } from "../src/components/core/Toast";
import { draftStorageKey } from "../src/lib/drafts";
import type { Note, Session } from "../src/lib/types";
let root: Root;
let container: HTMLDivElement;
let editor: ReturnType<typeof useDraftEditor>;
let auth: ReturnType<typeof useAuth>;
function Harness({ children, note }: { children?: ReactNode; note?: Note }) {
  auth = useAuth();
  editor = useDraftEditor({ draftKey: "compose", note });
  return children;
}
beforeEach(async () => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  queryClient.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient.setQueryData(["meta"], { setup_pending: false });
  queryClient.setQueryData(["session"], { owner_id: "owner" });
  vi.spyOn(api, "meta").mockResolvedValue({ setup_pending: false } as Awaited<
    ReturnType<typeof api.meta>
  >);
  vi.spyOn(api, "session").mockResolvedValue({ owner_id: "owner" });
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    );
    await vi.advanceTimersByTimeAsync(0);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  // A refetch still waiting would never run once the clock is gone.
  await vi.runOnlyPendingTimersAsync();
  container.remove();
  queryClient.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it("keeps new capture local across idle and leave until explicitly saved", async () => {
  const create = vi
    .spyOn(api, "createNote")
    .mockImplementation(
      async (body) => ({ id: "new-note", body, version: 1 }) as Note,
    );
  // Controller binds transport at mount, so re-mount after replacing it.
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness key="test" />
      </QueryClientProvider>,
    );
  });
  act(() => editor.setBody("draft"));
  expect(
    JSON.parse(localStorage.getItem(draftStorageKey("owner", "compose"))!).body,
  ).toBe("draft");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4999);
  });
  expect(create).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60001);
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(create).not.toHaveBeenCalled();
  await act(async () => {
    await editor.save();
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(editor.body).toBe("");
});
it("does not publish a new capture while typing continuously", async () => {
  const create = vi
    .spyOn(api, "createNote")
    .mockImplementation(
      async (body) => ({ id: "new-note", body, version: 1 }) as Note,
    );
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness key="continuous" />
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 15; i++) {
    act(() => editor.setBody(`draft ${i}`));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
  }
  expect(create).not.toHaveBeenCalled();
});
it("does not loop on validation failures and allows a corrected draft", async () => {
  const { ApiError } = await import("../src/lib/errors");
  const create = vi
    .spyOn(api, "createNote")
    .mockRejectedValue(new ApiError(422, "validation_failed"));
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness key="validation" />
      </QueryClientProvider>,
    );
  });
  act(() => editor.setBody("invalid"));
  await act(async () => {
    await editor.save();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120000);
  });
  expect(create).toHaveBeenCalledTimes(1);
  act(() => editor.setBody("corrected"));
  await act(async () => {
    await editor.save();
  });
  expect(create).toHaveBeenCalledTimes(2);
});

it("locks stale sessions while keeping owner drafts, then restores them after sign-in", async () => {
  vi.spyOn(api, "login").mockResolvedValue(undefined);
  vi.spyOn(api, "createNote").mockImplementation(() => new Promise(() => {}));
  act(() => editor.setBody("recover me"));
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ code: "unauthenticated" }), { status: 401 }),
  );
  await act(async () => {
    await api.request("/api/v1/notes").catch(() => undefined);
  });
  expect(localStorage.getItem(draftStorageKey("owner", "compose"))).toContain(
    "recover me",
  );
  expect(editor.body).toBe("");
  await act(async () => {
    await auth.login("test password");
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(editor.body).toBe("recover me");
});
it("rehydrates the same account and active space after password setup rotates its cookie", async () => {
  const existing: Session = {
    owner_id: "existing-account",
    user_id: "existing-account",
    workspace_id: "shared-library",
    workspace_role: "editor",
    credential_id: "sso-cookie",
    auth_method: "oidc",
  };
  vi.spyOn(api, "login").mockResolvedValue(undefined);
  const register = vi.spyOn(api, "register");
  vi.mocked(api.session).mockResolvedValue(existing);
  await act(async () => {
    await auth.login("existing sso fixture");
    await vi.advanceTimersByTimeAsync(0);
  });
  queryClient.setQueryData(["private-settings"], { stale: true });
  const rotated: Session = {
    ...existing,
    credential_id: "password-cookie",
    auth_method: "local",
  };
  vi.mocked(api.session).mockResolvedValue(rotated);
  const selected = vi.spyOn(api, "workspaceSession").mockResolvedValue(rotated);
  await act(async () => {
    await auth.refresh();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(selected).toHaveBeenCalledExactlyOnceWith("shared-library");
  expect(currentSession()).toEqual(rotated);
  expect(auth.status).toBe("authenticated");
  expect(queryClient.getQueryData(["session"])).toEqual(rotated);
  expect(queryClient.getQueryData(["private-settings"])).toBeUndefined();
  expect(register).not.toHaveBeenCalled();
});
it("long-polls only while visible and aborts the previous poll on hide", async () => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
  const changes = vi
    .spyOn(api, "changes")
    .mockImplementation(() => new Promise(() => {}));
  function Watcher() {
    useLiveChanges(true);
    return null;
  }
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness>
          <Watcher />
        </Harness>
      </QueryClientProvider>,
    );
  });
  expect(changes).toHaveBeenCalledTimes(1);
  const signal = changes.mock.calls[0][2];
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "hidden",
  });
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(changes).toHaveBeenCalledTimes(1);
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(changes).toHaveBeenCalledTimes(2);
});
it("invalidates note content and plugin slots on visible long-poll changes", async () => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
  vi.spyOn(api, "changes")
    .mockResolvedValueOnce({ cursor: "epoch.4", plugins_rev: 2, changed: true })
    .mockImplementation(() => new Promise(() => {}));
  const invalidate = vi
    .spyOn(queryClient, "invalidateQueries")
    .mockResolvedValue();
  function Watcher() {
    useLiveChanges(true);
    return null;
  }
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness>
          <Watcher />
        </Harness>
      </QueryClientProvider>,
    );
  });
  await act(() => vi.advanceTimersByTimeAsync(100));
  const keys = invalidate.mock.calls.map(([options]) => options?.queryKey?.[0]);
  for (const key of [
    "notes",
    "note",
    "slip",
    "plugin-panel",
    "manifest",
    "catalog",
    "settings",
    "plugin-settings",
  ])
    expect(keys).toContain(key);
});

it("refetches once for the two reports of a save, and at once for who waits", async () => {
  let stored = 1;
  const load = vi.fn(async () => {
    const read = stored;
    await new Promise((done) => setTimeout(done, 50));
    return read;
  });
  function List() {
    return useApiQuery(["notes", "refetch"], load).data;
  }
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <List />
      </QueryClientProvider>,
    );
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(load).toHaveBeenCalledTimes(1);
  stored = 2;
  invalidateContentSoon();
  await act(() => vi.advanceTimersByTimeAsync(60));
  stored = 3;
  invalidateContentSoon();
  await act(() => vi.advanceTimersByTimeAsync(40 + 60));
  expect(load).toHaveBeenCalledTimes(2);
  expect(container.textContent).toBe("3");
  // A report that comes while a refetch is under way still gets its own.
  invalidateContentSoon();
  await act(() => vi.advanceTimersByTimeAsync(110));
  stored = 4;
  invalidateContentSoon();
  await act(() => vi.advanceTimersByTimeAsync(160));
  expect(load).toHaveBeenCalledTimes(4);
  expect(container.textContent).toBe("4");
  // An awaited refetch does not wait for the window and takes a waiting report along.
  stored = 5;
  invalidateContentSoon();
  let settled = false;
  void invalidateContent().then(() => {
    settled = true;
    expect(queryClient.getQueryData(["notes", "refetch"])).toBe(5);
  });
  await act(() => vi.advanceTimersByTimeAsync(50));
  expect(settled).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(load).toHaveBeenCalledTimes(5);
});

it("unticks a box tapped again before the list shows the first tick", async () => {
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  let stored = { body: "- [ ] a", version: 1 };
  const update = vi
    .spyOn(api, "updateNote")
    .mockImplementation(async (id, body, version) => {
      await wait(20);
      if (version !== stored.version)
        throw new ApiError(409, "version_conflict", "changed");
      stored = { body, version: version + 1 };
      return { ...stored, id } as Note;
    });
  const load = async () => {
    const read = stored;
    await wait(40);
    return {
      ...read,
      id: "tapped",
      title: "Tapped",
      html: `<ul><li><input type="checkbox" data-checkbox-offset="3"${read.body.includes("[x]") ? " checked" : ""}> a</li></ul>`,
      labels: [],
      suggestions: [],
      annotations: [],
      created_at: "2026-10-01T10:00:00Z",
    } as unknown as Note;
  };
  function List() {
    const note = useApiQuery(["notes", "tapped"], load).data;
    return note ? <NoteCard note={note} /> : null;
  }
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <List />
        </ToastProvider>
      </QueryClientProvider>,
    );
  });
  const box = () => container.querySelector<HTMLInputElement>("article input")!;
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  await pass(50);
  act(() => box().click());
  await pass(90);
  expect(stored.body).toBe("- [x] a");
  act(() => box().click());
  expect(box().checked).toBe(false);
  await pass(300);
  expect(stored).toEqual({ body: "- [ ] a", version: 3 });
  expect(box().checked).toBe(false);
  // A change made elsewhere is what the next tick starts from.
  stored = { body: "- [ ] a\nmore", version: 4 };
  void invalidateContent();
  await pass(50);
  act(() => box().click());
  await pass(300);
  expect(stored).toEqual({ body: "- [x] a\nmore", version: 5 });
  expect(box().checked).toBe(true);
  expect(update).toHaveBeenCalledTimes(3);
});

it("retries queued captures restored from storage after idle without an online event", async () => {
  const key = "00000000-0000-4000-8000-000000000001";
  localStorage.setItem(
    draftStorageKey("owner", "compose"),
    JSON.stringify({
      body: "queued",
      revision: 1,
      pending: { body: "queued", revision: 1, key },
    }),
  );
  const create = vi
    .spyOn(api, "createNote")
    .mockImplementation(
      async (body) => ({ id: "created", body, version: 1 }) as Note,
    );
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness key="queued" />
      </QueryClientProvider>,
    );
  });
  expect(editor.submitted).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4999);
  });
  expect(create).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(create).toHaveBeenCalledWith("queued", key);
  expect(editor.body).toBe("");
  expect(editor.submitted).toBe(false);
});

it("starts a fresh draft on submit, shows the capture at once and keeps typing during the save as the next capture", async () => {
  let acknowledge!: (note: Note) => void;
  const create = vi.spyOn(api, "createNote").mockImplementation(
    () =>
      new Promise<Note>((resolve) => {
        acknowledge = resolve;
      }),
  );
  const update = vi.spyOn(api, "updateNote");
  queryClient.setQueryData(["notes", { view: "timeline", limit: 50 }], {
    pages: [{ notes: [], next_cursor: null }],
    pageParams: [undefined],
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness key="newer" />
      </QueryClientProvider>,
    );
  });
  act(() => editor.setBody("submitted #idea"));
  act(() => {
    void editor.save();
  });
  expect(editor.body).toBe("");
  const shown = queryClient.getQueryData<{
    pages: { notes: Note[] }[];
  }>(["notes", { view: "timeline", limit: 50 }])!.pages[0]!.notes;
  expect(shown.map((note) => [note.body, note.labels])).toEqual([
    ["submitted #idea", ["idea"]],
  ]);
  const timeline = (notes: Note[]) =>
    queryClient.setQueryData(["notes", { view: "timeline", limit: 50 }], {
      pages: [{ notes, next_cursor: null }],
      pageParams: [undefined],
    });
  const bodies = () =>
    queryClient
      .getQueryData<{
        pages: { notes: Note[] }[];
      }>(["notes", { view: "timeline", limit: 50 }])!
      .pages[0]!.notes.map((note) => note.body);
  // A refetch before the server answers keeps the capture on screen.
  await act(async () => {
    timeline([]);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(bodies()).toEqual(["submitted #idea"]);
  act(() => editor.setBody("newer typing"));
  await act(async () => {
    acknowledge({ id: "created", body: "submitted #idea", version: 1 } as Note);
  });
  await act(async () => {
    timeline([{ id: "created", body: "submitted #idea", version: 1 } as Note]);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(bodies()).toEqual(["submitted #idea"]);
  expect(editor.body).toBe("newer typing");
  expect(editor.submitted).toBe(false);
  await act(async () => {
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(60000);
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(update).not.toHaveBeenCalled();
  expect(editor.body).toBe("newer typing");
});

it("explicit sign-out clears only this owner and prevents the editor from saving", async () => {
  vi.spyOn(api, "logout").mockResolvedValue(undefined);
  const create = vi
    .spyOn(api, "createNote")
    .mockImplementation(() => new Promise(() => {}));
  act(() => editor.setBody("private"));
  localStorage.setItem(draftStorageKey("other", "compose"), "other account");
  await act(async () => {
    await auth.logout();
  });
  expect(localStorage.getItem(draftStorageKey("owner", "compose"))).toBeNull();
  expect(localStorage.getItem(draftStorageKey("other", "compose"))).toBe(
    "other account",
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(create).not.toHaveBeenCalled();
});

it("autosaves an existing note after idle and on leaving", async () => {
  vi.spyOn(api, "login").mockResolvedValue(undefined);
  const note = { id: "existing", body: "before", version: 1 } as Note;
  const update = vi
    .spyOn(api, "updateNote")
    .mockImplementation(async (id, body, version) => ({
      ...note,
      id,
      body,
      version: version + 1,
    }));
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness key="existing" note={note} />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await auth.login("fixture");
  });
  act(() => editor.setBody("after idle"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4999);
  });
  expect(update).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(update).toHaveBeenCalledWith(
    "existing",
    "after idle",
    1,
    expect.any(String),
  );
  act(() => editor.setBody("on leave"));
  await act(async () => {
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(update).toHaveBeenLastCalledWith(
    "existing",
    "on leave",
    2,
    expect.any(String),
  );
});
it("asks for changes again, without its cursor, after the server refused it", async () => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
  const changes = vi
    .spyOn(api, "changes")
    .mockResolvedValueOnce({ cursor: "old.4", plugins_rev: 2, changed: false })
    .mockRejectedValueOnce(new ApiError(422, "validation_failed"))
    .mockImplementation(() => new Promise(() => {}));
  function Watcher() {
    useLiveChanges(true);
    return null;
  }
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness>
          <Watcher />
        </Harness>
      </QueryClientProvider>,
    );
  });
  expect(changes.mock.calls.map(([cursor]) => cursor)).toEqual([
    undefined,
    "old.4",
  ]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30000);
  });
  expect(changes.mock.calls[2].slice(0, 2)).toEqual([undefined, 2]);
});
