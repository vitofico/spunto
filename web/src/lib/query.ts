import { localizeCatalog } from "./localizePlugins";
import { t, useLanguage } from "./i18n";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { api, onRequestSettled, onUnauthorized } from "./api";
import { ApiError } from "./errors";
import { carryRotatedDrafts, eraseOwnerDrafts, keptDrafts } from "./drafts";
import type {
  Manifest,
  NoteFilters,
  SearchFilters,
  Session,
  Workspace,
} from "./types";
import {
  invalidateRequests,
  sessionIdentity,
  setRequestIdentity,
} from "./identity";
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30000,
      refetchOnWindowFocus: true,
      retry: (attempt, error) =>
        error instanceof ApiError && error.retryable && attempt < 2,
    },
    mutations: { retry: false },
  },
});
let activeOwner: string | null = null;
let activeSession: Session | null = null;
let switchingWorkspace = false;
let refreshingAuthentication = false;
let authenticationAction = false;
let authenticationRevision = 0;
let authenticationIssue: Error | null = null;
let workspaceIssue: string | null = null;
function workspaceStorageKey(session: Session) {
  return (
    "spunto:workspace:" +
    JSON.stringify([
      session.user_id ?? session.owner_id,
      session.credential_id ?? "session",
    ])
  );
}
let signedOut = false;
try {
  signedOut = ["1", "identity-changed"].includes(
    localStorage.getItem("spunto:signed-out") ?? "",
  );
} catch {}
function setSignedOut(value: boolean, marker: "1" | "identity-changed" = "1") {
  signedOut = value;
  try {
    if (value) localStorage.setItem("spunto:signed-out", marker);
    else localStorage.removeItem("spunto:signed-out");
  } catch {}
}
function cancelAuthentication() {
  authenticationRevision++;
  refreshingAuthentication = false;
  authenticationAction = false;
  invalidateRequests();
}
const authListeners = new Set<() => void>();
function ownerChanged(owner: string | null) {
  if (!owner) {
    activeSession = null;
    setRequestIdentity(null);
  }
  activeOwner = owner;
  for (const listener of authListeners) listener();
}
export function subscribeOwner(listener: () => void) {
  authListeners.add(listener);
  return () => {
    authListeners.delete(listener);
  };
}
function activateSession(session: Session) {
  const next = sessionIdentity(session);
  if (activeOwner && activeOwner !== next) {
    ownerChanged(null);
    void queryClient.cancelQueries({
      predicate: (query) =>
        !["meta", "session"].includes(String(query.queryKey[0])),
    });
    queryClient.removeQueries({
      predicate: (query) =>
        !["meta", "session"].includes(String(query.queryKey[0])),
    });
  }
  activeSession = session;
  setRequestIdentity(session);
  ownerChanged(next);
}
export function currentSession() {
  return activeSession;
}
export function useWorkspaceRole() {
  return useSyncExternalStore(
    subscribeOwner,
    () => activeSession?.workspace_role ?? "owner",
    () => "owner",
  );
}
export function useHosted() {
  return useSyncExternalStore(
    subscribeOwner,
    () => !!activeSession?.workspace_id,
    () => false,
  );
}
export function useWorkspaceIssue() {
  return useSyncExternalStore(
    subscribeOwner,
    () => workspaceIssue,
    () => null,
  );
}
export async function switchWorkspace(workspace: Workspace | string) {
  const workspaceId = typeof workspace === "string" ? workspace : workspace.id;
  const session = activeSession;
  if (
    !session ||
    switchingWorkspace ||
    refreshingAuthentication ||
    session.workspace_id === workspaceId
  )
    return;
  const revision = authenticationRevision;
  switchingWorkspace = true;
  workspaceIssue = null;
  // Synchronous deactivation stops autosave before the request namespace changes.
  ownerChanged(null);
  await queryClient.cancelQueries();
  queryClient.clear();
  let next: Session | null = session;
  try {
    const validated = await api.workspaceSession(workspaceId);
    if (signedOut || revision !== authenticationRevision)
      throw new ApiError(401, "unauthenticated");
    if (
      (validated.user_id ?? validated.owner_id) !==
        (session.user_id ?? session.owner_id) ||
      validated.credential_id !== session.credential_id ||
      validated.workspace_id !== workspaceId
    )
      throw new ApiError(409, "identity_changed");
    next = validated;
    try {
      sessionStorage.setItem(workspaceStorageKey(session), workspaceId);
    } catch {}
  } catch (error) {
    workspaceIssue =
      error instanceof Error
        ? error.message
        : t("query.could_not_open_this_space");
    if (error instanceof ApiError && [401, 409].includes(error.status))
      next = null;
    try {
      sessionStorage.removeItem(workspaceStorageKey(session));
    } catch {}
    throw error;
  } finally {
    switchingWorkspace = false;
    if (signedOut || revision !== authenticationRevision) next = null;
    if (next) activateSession(next);
    else ownerChanged(null);
    queryClient.setQueryData(["session"], next);
    void queryClient.invalidateQueries();
  }
}
export function startSSO() {
  cancelAuthentication();
  setSignedOut(false);
}
export async function refreshAuthentication(preserveContext = true) {
  if (switchingWorkspace || (preserveContext && (!activeSession || signedOut)))
    throw new ApiError(409, "identity_changed");
  const previous = preserveContext ? activeSession : null;
  await authenticationTransition(previous);
}
async function authenticationTransition(
  previous: Session | null,
  action?: () => Promise<void>,
) {
  const revision = ++authenticationRevision;
  authenticationIssue = null;
  refreshingAuthentication = true;
  authenticationAction = !!action;
  invalidateRequests();
  ownerChanged(null);
  try {
    await queryClient.cancelQueries();
    if (revision !== authenticationRevision)
      throw new ApiError(409, "identity_changed");
    if (action) await action();
    if (revision !== authenticationRevision)
      throw new ApiError(409, "identity_changed");
    authenticationAction = false;
    queryClient.clear();
    const value = previous?.workspace_id
      ? await api.workspaceSession(previous.workspace_id)
      : await api.session();
    if (
      revision !== authenticationRevision ||
      (previous &&
        ((value.user_id ?? value.owner_id) !==
          (previous.user_id ?? previous.owner_id) ||
          value.workspace_id !== previous.workspace_id))
    )
      throw new ApiError(409, "identity_changed");
    if (
      previous?.workspace_id &&
      previous.credential_id !== value.credential_id
    )
      carryRotatedDrafts(
        localStorage,
        sessionIdentity(previous),
        sessionIdentity(value),
      );
    if (previous && value.workspace_id) {
      try {
        sessionStorage.setItem(workspaceStorageKey(value), value.workspace_id);
      } catch {}
    }
    setSignedOut(false);
    queryClient.setQueryData(["session"], value);
    refreshingAuthentication = false;
    activateSession(value);
    void queryClient.invalidateQueries();
  } catch (error) {
    if (revision === authenticationRevision && error instanceof Error) {
      authenticationIssue = error;
      if (
        error instanceof ApiError &&
        ["draft_recovery_required", "identity_changed"].includes(error.code)
      )
        setSignedOut(true, "identity-changed");
    }
    throw error;
  } finally {
    if (revision === authenticationRevision && refreshingAuthentication) {
      refreshingAuthentication = false;
      authenticationAction = false;
      ownerChanged(null);
      queryClient.setQueryData(["session"], null);
    }
  }
}
async function authenticate(action: () => Promise<void>) {
  if (switchingWorkspace) throw new ApiError(409, "identity_changed");
  await authenticationTransition(null, action);
}
export function currentOwner() {
  return activeOwner;
}
export function useOwner() {
  return useSyncExternalStore(
    (listener) => {
      authListeners.add(listener);
      return () => {
        authListeners.delete(listener);
      };
    },
    currentOwner,
    () => null,
  );
}
onUnauthorized((reason) => {
  if (reason === "identity_changed") setSignedOut(true, "identity-changed");
  cancelAuthentication();
  ownerChanged(null);
  void queryClient.cancelQueries({
    predicate: (query) =>
      !["meta", "session"].includes(String(query.queryKey[0])),
  });
  queryClient.removeQueries({
    predicate: (query) =>
      !["meta", "session"].includes(String(query.queryKey[0])),
  });
  queryClient.setQueryData(["session"], null);
});
/**
 * Another tab removed the signed-out marker. It may only be on its way to single
 * sign-on, so this tab stays signed out, silently, until the server has a session.
 */
async function resumeSession() {
  // A sign-in under way here settles this itself; a refused check would cancel it.
  if (refreshingAuthentication) return;
  const revision = authenticationRevision;
  const value = await api.session().catch(() => null);
  if (!value || !signedOut || revision !== authenticationRevision) return;
  signedOut = false;
  queryClient.setQueryData(["session"], value);
  // useAuth activates the session, and with it the space this tab had open.
  ownerChanged(null);
}
if (typeof window !== "undefined") {
  // Single sign-on finishes on another page and leaves no event, so ask again on return.
  document.addEventListener("visibilitychange", () => {
    if (!signedOut || document.visibilityState !== "visible") return;
    try {
      if (localStorage.getItem("spunto:signed-out") !== null) return;
    } catch {
      return;
    }
    void resumeSession();
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== "spunto:signed-out") return;
    if (event.newValue === null) {
      if (signedOut) void resumeSession();
    } else if (["1", "identity-changed"].includes(event.newValue)) {
      const owner = activeOwner;
      cancelAuthentication();
      signedOut = true;
      ownerChanged(null);
      void queryClient.cancelQueries();
      // Deactivation persists pending work. Only explicit logout erases it;
      // an unexpected cookie in another tab must keep recoverable drafts.
      if (owner && event.newValue === "1")
        try {
          eraseOwnerDrafts(localStorage, owner);
        } catch {}
      queryClient.clear();
      queryClient.setQueryData(["session"], null);
    }
  });
}
/** The server gave no answer at all: a refusal such as a 401 is an answer, for the sign-in screen. */
function unanswered(query: { isLoadingError: boolean; error: unknown }) {
  return (
    query.isLoadingError &&
    !(query.error instanceof ApiError && !query.error.retryable)
  );
}
export function useAuth() {
  useSyncExternalStore(
    subscribeOwner,
    () =>
      `${authenticationRevision}:${refreshingAuthentication}:${authenticationAction}:${switchingWorkspace}:${signedOut}`,
    () => "",
  );
  const meta = useQuery({
    queryKey: ["meta"],
    queryFn: api.meta,
    retry: false,
  });
  const session = useQuery({
    queryKey: ["session"],
    queryFn: async () => {
      const revision = authenticationRevision;
      try {
        const value = await api.session();
        if (revision !== authenticationRevision)
          throw new ApiError(409, "identity_changed");
        return value;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        if (
          error instanceof ApiError &&
          (error.status === 403 ||
            (error.status === 404 && error.code === "workspace_unavailable")) &&
          activeSession?.workspace_id
        ) {
          ownerChanged(null);
          await queryClient.cancelQueries({
            predicate: (query) =>
              !["meta", "session"].includes(String(query.queryKey[0])),
          });
          queryClient.removeQueries({
            predicate: (query) =>
              !["meta", "session"].includes(String(query.queryKey[0])),
          });
          try {
            return await api.personalSession();
          } catch {
            return null;
          }
        }
        throw error;
      }
    },
    retry: false,
    enabled:
      !signedOut &&
      !refreshingAuthentication &&
      !switchingWorkspace &&
      meta.data?.setup_pending === false,
  });
  useLayoutEffect(() => {
    if (switchingWorkspace || refreshingAuthentication) return;
    if (!signedOut && session.data) {
      // A remembered space is selected only after the server validates current membership.
      const starting = !activeOwner;
      const value = session.data;
      activateSession(value);
      if (starting && value.workspace_id) {
        let saved: string | null = null;
        try {
          saved = sessionStorage.getItem(workspaceStorageKey(value));
        } catch {}
        if (saved && saved !== value.workspace_id)
          void switchWorkspace({
            id: saved,
            name: "",
            role: "viewer",
            personal: false,
          }).catch(() => {});
      }
    } else ownerChanged(null);
  }, [session.data]);
  const login = useMutation({
    mutationFn: ({
      password,
      username,
    }: {
      password: string;
      username?: string;
    }) =>
      authenticate(() =>
        username === undefined
          ? api.login(password)
          : api.login(password, username),
      ),
  });
  const register = useMutation({
    mutationFn: ({
      username,
      password,
    }: {
      username: string;
      password: string;
    }) => authenticate(() => api.register(username, password)),
  });
  const setup = useMutation({
    mutationFn: ({ code, password }: { code: string; password: string }) =>
      api.setup(code, password),
    onSuccess: async () => {
      setSignedOut(false);
      queryClient.clear();
      const value = await api.session();
      activateSession(value);
      queryClient.setQueryData(["session"], value);
      void queryClient.invalidateQueries();
    },
  });
  const logout = useMutation({
    mutationFn: async () => {
      const owner = activeOwner;
      // Stop editors and requests before clearing drafts, so a delayed ACK cannot recreate private data.
      cancelAuthentication();
      setSignedOut(true);
      ownerChanged(null);
      await queryClient.cancelQueries();
      try {
        await api.logout();
      } finally {
        if (owner)
          try {
            eraseOwnerDrafts(localStorage, owner);
          } catch {}
        queryClient.clear();
        queryClient.setQueryData(["session"], null);
      }
    },
  });
  const status:
    "loading" | "authenticated" | "anonymous" | "setup" | "unreachable" =
    (refreshingAuthentication && !authenticationAction) || switchingWorkspace
      ? "loading"
      : meta.data?.setup_pending
        ? "setup"
        : !session.data &&
            (unanswered(meta) || (!signedOut && unanswered(session)))
          ? "unreachable"
          : signedOut
            ? "anonymous"
            : meta.isPending || session.isPending
              ? "loading"
              : session.data
                ? "authenticated"
                : "anonymous";
  return {
    status,
    session: session.data,
    login: (password: string, username?: string) =>
      login.mutateAsync({ password, username }),
    register: (username: string, password: string) =>
      register.mutateAsync({ username, password }),
    refresh: () => refreshAuthentication(),
    reconnect: () => {
      void meta.refetch();
      if (session.isError) void session.refetch();
    },
    reconnecting: meta.isFetching || session.isFetching,
    setup: (code: string, password: string) =>
      setup.mutateAsync({ code, password }),
    logout: () => logout.mutateAsync(),
    error:
      authenticationIssue ??
      login.error ??
      register.error ??
      setup.error ??
      logout.error ??
      session.error ??
      meta.error,
  };
}
export function useNotes(filters: NoteFilters = {}) {
  return useInfiniteQuery({
    queryKey: ["notes", filters],
    initialPageParam: filters.cursor,
    queryFn: ({ pageParam, signal }) =>
      api.notes({ ...filters, cursor: pageParam }, signal),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
}
export function useSearch(
  q: string,
  filters: SearchFilters = {},
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: ["search", q, filters],
    enabled,
    initialPageParam: filters.cursor,
    queryFn: ({ pageParam, signal }) =>
      api.search(q, { ...filters, cursor: pageParam }, signal),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
}
/** The last settled value stays on screen while the next one loads. */
export function useSettled<T>(value: T, loading: boolean) {
  const settled = useRef(value);
  if (!loading) settled.current = value;
  return settled.current;
}
export function useNote(id: string) {
  return useQuery({
    queryKey: ["note", id],
    queryFn: ({ signal }) => api.note(id, signal),
    enabled: !!id,
  });
}
export function useLabels() {
  return useQuery({ queryKey: ["labels"], queryFn: api.labels });
}
export function useManifest(enabled = true) {
  const language = useLanguage();
  // Older manifests rely on the catalog for bundled plugin provenance.
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: api.catalog,
    enabled: enabled && language !== "en",
  });
  const provenance = language === "en" ? undefined : catalog.data?.plugins;
  const select = useCallback(
    (data: Manifest) => localizeCatalog(data, provenance),
    [language, provenance],
  );
  return useQuery({
    queryKey: ["manifest"],
    queryFn: api.manifest,
    enabled,
    select,
  });
}
export function useHistory(id: string, enabled = true) {
  return useQuery({
    queryKey: ["history", id],
    queryFn: () => api.history(id),
    enabled: !!id && enabled,
  });
}
export function useApiQuery<T>(
  key: readonly unknown[],
  loader: () => Promise<T>,
) {
  return useQuery({ queryKey: key, queryFn: loader });
}
let refresh:
  | {
      timer: ReturnType<typeof setTimeout>;
      done: Promise<void>;
      resolve: (done: Promise<void>) => void;
    }
  | undefined;
/** Refetch now. Whoever awaits this sees data read after the call. */
export function invalidateContent() {
  const waiting = refresh;
  refresh = undefined;
  clearTimeout(waiting?.timer);
  const done = invalidateContentFor(queryClient);
  waiting?.resolve(done);
  return done;
}
/**
 * Each save is reported twice within moments, by its own answer and by the change feed.
 * Reports up to 100 ms apart share one refetch, which starts after all of them.
 * Until the returned promise settles, the screen may still show what was there before the save.
 */
export function invalidateContentSoon() {
  if (!refresh) {
    let resolve!: (done: Promise<void>) => void;
    const done = new Promise<void>((settle) => (resolve = settle));
    const timer = setTimeout(() => void invalidateContent(), 100);
    refresh = { timer, done, resolve };
  }
  return refresh.done;
}
/** Use the same content prefixes with the QueryClient that owns the current UI. */
export async function invalidateContentFor(client: QueryClient) {
  await Promise.all(
    [
      "notes",
      "note",
      "search",
      "note-picker",
      "labels",
      "history",
      "suggestions",
      "status",
      "slip",
      "plugin-panel",
      "label-impact",
      "shared-notes",
      "shared-note",
    ].map((key) => client.invalidateQueries({ queryKey: [key] })),
  );
}
export function useApiMutation<T, R>(
  action: (input: T) => Promise<R>,
  keys: readonly string[] = [
    "notes",
    "note",
    "search",
    "labels",
    "history",
    "suggestions",
    "manifest",
    "catalog",
    "settings",
  ],
) {
  return useMutation({
    mutationFn: action,
    onSuccess: () =>
      Promise.all(
        keys.map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
      ),
  });
}
export const useRenameLabel = () =>
  useApiMutation(
    ({ from, to, revision }: { from: string; to: string; revision?: string }) =>
      api.renameLabel(from, to, revision),
  );
export const useDeleteLabel = () =>
  useApiMutation(({ path, revision }: { path: string; revision?: string }) =>
    api.deleteLabel(path, revision),
  );
let feedFailing = false;
const syncListeners = new Set<() => void>();
function setFeedFailing(value: boolean) {
  if (feedFailing === value) return;
  feedFailing = value;
  for (const listener of syncListeners) listener();
}
function subscribeSync(listener: () => void) {
  syncListeners.add(listener);
  const stop = onRequestSettled(listener);
  for (const event of ["online", "offline", "storage", "spunto:drafts"])
    window.addEventListener(event, listener);
  return () => {
    syncListeners.delete(listener);
    stop();
    for (const event of ["online", "offline", "storage", "spunto:drafts"])
      window.removeEventListener(event, listener);
  };
}
/** Commands can reach the API even when the live change feed is interrupted. */
export function useBrowserOnline() {
  return useSyncExternalStore(
    subscribeSync,
    () => navigator.onLine,
    () => true,
  );
}

/**
 * One sync state for the rail and the banner: offline when the browser says so or
 * the change feed keeps failing, plus the saves still waiting on this device.
 */
export function useSyncState() {
  const owner = useOwner();
  const online = useSyncExternalStore(
    subscribeSync,
    () => navigator.onLine && !feedFailing,
    () => true,
  );
  const waiting = useSyncExternalStore(
    subscribeSync,
    () => {
      try {
        return owner ? keptDrafts(localStorage, owner).waiting : 0;
      } catch {
        return 0;
      }
    },
    () => 0,
  );
  return { online, waiting };
}
/** A single app-level watcher; hidden tabs abort the poll and focus starts a fresh one. */
export function useLiveChanges(enabled: boolean) {
  const owner = useOwner();
  const last = useRef<{ cursor?: string; rev: number }>({ rev: 0 });
  useEffect(() => {
    last.current = { rev: 0 };
    if (!enabled || !owner) return;
    let stopped = false;
    let controller: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      const requestController = new AbortController();
      controller = requestController;
      try {
        const result = await api.changes(
          last.current.cursor,
          last.current.rev,
          requestController.signal,
        );
        if (stopped) return;
        setFeedFailing(false);
        const pluginsChanged = result.plugins_rev !== last.current.rev;
        last.current = { cursor: result.cursor, rev: result.plugins_rev };
        if (result.changed) {
          invalidateContentSoon();
          if (pluginsChanged)
            for (const key of [
              "manifest",
              "catalog",
              "settings",
              "plugin-settings",
            ])
              void queryClient.invalidateQueries({ queryKey: [key] });
        }
        if (!stopped) void poll();
      } catch (error) {
        if (stopped || requestController.signal.aborted) return;
        const refused = error instanceof ApiError && !error.retryable;
        // Signing in again or reopening the space starts a new feed.
        if (
          refused &&
          (error.status === 401 || error.code === "identity_changed")
        )
          return;
        // Any other refusal may be about the cursor, or a proxy during an update.
        if (refused) last.current.cursor = undefined;
        else setFeedFailing(true);
        retry = setTimeout(() => void poll(), refused ? 30000 : 5000);
      }
    };
    const visibility = () => {
      controller?.abort();
      clearTimeout(retry);
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", visibility);
    // Back online: ask again now instead of waiting for the retry timer.
    window.addEventListener("online", visibility);
    void poll();
    return () => {
      stopped = true;
      controller?.abort();
      clearTimeout(retry);
      setFeedFailing(false);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", visibility);
    };
  }, [enabled, owner]);
}
