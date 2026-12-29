import { getLanguage, t } from "./i18n";
import createClient from "openapi-fetch";
import type { paths } from "./api-types";
import { ApiError, problem, safeError } from "./errors";
import { rememberAttachmentMime } from "./noteToolInputs";
import {
  assertCurrentRequest,
  actorHeaders,
  requestGeneration,
  workspaceHeaders,
} from "./identity";
import type {
  Args,
  SignedInAccount,
  Attachment,
  Credential,
  DecisionFields,
  Flags,
  Manifest,
  Meta,
  Note,
  NoteDetail,
  NoteFilters,
  NotePage,
  Plugin,
  PluginCatalog,
  ServerStatus,
  Preferences,
  Revision,
  Schema,
  SearchFilters,
  SearchPage,
  Session,
  Suggestion,
  SuggestionDecision,
  TokenInput,
  Label,
  AIStatus,
  AIModelInventory,
  AIModelSelections,
  AIHealth,
  AICapability,
  VectorStatus,
  Workspace,
  AccessGrant,
  SharedNote,
  AuthOptions,
  AccountSecurity,
  NotificationFeed,
} from "./types";

let unauthorized: (reason?: string) => void = () => {};
export function onUnauthorized(callback: (reason?: string) => void) {
  unauthorized = callback;
}
const settledListeners = new Set<() => void>();
/** Runs after any request settles, once the caller's own handlers have run (sync state). */
export function onRequestSettled(listener: () => void) {
  settledListeners.add(listener);
  return () => {
    settledListeners.delete(listener);
  };
}
function settled() {
  setTimeout(() => {
    for (const listener of settledListeners) listener();
  });
}
const responseGenerations = new WeakMap<Response, number>();
async function check(
  response: Response,
  generation = responseGenerations.get(response) ?? requestGeneration(),
) {
  if (!response.ok) {
    let body: unknown;
    try {
      body = await response.clone().json();
    } catch {
      body = undefined;
    }
    assertCurrentRequest(generation);
    if (
      response.status === 409 &&
      body &&
      typeof body === "object" &&
      "code" in body &&
      body.code === "identity_changed"
    )
      unauthorized("identity_changed");
    if (
      response.status === 401 &&
      !(
        body &&
        typeof body === "object" &&
        "code" in body &&
        ["wrong_password", "wrong_setup_code"].includes(String(body.code))
      )
    )
      unauthorized();
    throw problem(response.status, body, response);
  }
}
export const generatedClient = createClient<paths>({
  baseUrl:
    typeof location === "undefined" ? "http://localhost" : location.origin,
  credentials: "same-origin",
  fetch: async (input) => {
    const generation = requestGeneration();
    const response = await globalThis.fetch(
      new Request(input, { headers: workspaceHeaders(input.headers) }),
    );
    assertCurrentRequest(generation);
    responseGenerations.set(response, generation);
    return response;
  },
});
generatedClient.use({
  onResponse: async ({ response }) => {
    await check(response);
    return response;
  },
});
export function normalizeNote(note: Note): Note {
  return {
    ...note,
    suggestions: (note.suggestions ?? []).map((value) => {
      const raw = value as typeof value & { plugin_id?: string };
      return { ...raw, plugin: raw.plugin ?? raw.plugin_id ?? "" };
    }),
    annotations: (note.annotations ?? []).map((value) => {
      const raw = value as typeof value & { plugin_id?: string };
      const plugin = raw.plugin ?? raw.plugin_id ?? "";
      return {
        ...raw,
        plugin,
        id: raw.id ?? `${plugin}/${note.id}/${raw.kind}`,
      };
    }),
  };
}
function normalizeWire(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeWire);
  if (!value || typeof value !== "object") return value;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.id === "string" &&
    typeof raw.body === "string" &&
    typeof raw.version === "number"
  )
    return normalizeNote(raw as unknown as Note);
  return Object.fromEntries(
    Object.entries(raw).map(([key, item]) => [key, normalizeWire(item)]),
  );
}
function recipient(value: string) {
  const identifier = value.trim();
  return identifier.includes("@")
    ? { email: identifier }
    : { username: identifier };
}
async function result<T>(call: Promise<{ data?: unknown }>) {
  try {
    const generation = requestGeneration();
    const value = await call;
    assertCurrentRequest(generation);
    return normalizeWire(value.data) as T;
  } catch (error) {
    throw safeError(error);
  } finally {
    settled();
  }
}
export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: HeadersInit;
  signal?: AbortSignal;
  /** Milliseconds before a connection that stays silent counts as unreachable. */
  timeout?: number;
  workspace?: boolean;
  identity?: boolean;
  responseType?: "blob";
}
export interface PairingCode {
  code: string;
  public_url: string;
  expires_at: string;
}
export async function request<T = unknown>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  // Only same-origin relative endpoints; caller-controlled plugin URLs never receive cookies.
  if (
    !path.startsWith("/api/v1/") ||
    path.includes("..") ||
    path.includes("\\")
  )
    throw new ApiError(422, "validation_failed");
  const generation = requestGeneration();
  const signals = [
    options.signal,
    options.timeout && AbortSignal.timeout(options.timeout),
  ].filter((signal) => !!signal);
  try {
    const headers =
      options.workspace === false
        ? actorHeaders(options.headers)
        : workspaceHeaders(options.headers);
    if (
      path === "/api/v1/plugins" ||
      path.startsWith("/api/v1/plugins/") ||
      path === "/api/v1/collections" ||
      path.startsWith("/api/v1/note-assist/")
    )
      headers.set("Accept-Language", getLanguage());
    if (options.identity === false) {
      headers.delete("X-Spunto-Account");
      headers.delete("X-Spunto-Credential");
    }
    if (
      options.body !== undefined &&
      !(options.body instanceof Blob) &&
      !(options.body instanceof FormData)
    )
      headers.set("Content-Type", "application/json");
    const response = await fetch(path, {
      method: options.method ?? "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers,
      signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
      body:
        options.body === undefined
          ? undefined
          : options.body instanceof Blob || options.body instanceof FormData
            ? options.body
            : JSON.stringify(options.body),
    });
    assertCurrentRequest(generation);
    await check(response, generation);
    assertCurrentRequest(generation);
    const value =
      response.status === 204
        ? (undefined as T)
        : options.responseType === "blob"
          ? ((await response.blob()) as T)
          : (normalizeWire(await response.json()) as T);
    assertCurrentRequest(generation);
    return value;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw safeError(error);
  } finally {
    settled();
  }
}
const segment = encodeURIComponent;
/** A save repeats safely with its key, so a hung connection must not hold it for ever. */
const SAVE_TIMEOUT = 30000;
/** The server answers a change poll within 25 seconds. */
const FEED_TIMEOUT = 40000;
/** The most suggestions one Review request returns; a full answer may leave more waiting. */
export const REVIEW_LIMIT = 500;
export const api = {
  request,
  meta: () => request<Meta>("/api/v1/meta"),
  session: () => request<Session>("/api/v1/auth/session"),
  personalSession: () =>
    request<Session>("/api/v1/auth/session", { workspace: false }),
  workspaceSession: (id: string) =>
    request<Session>("/api/v1/auth/session", {
      workspace: false,
      headers: { "X-Spunto-Workspace": id },
    }),
  authOptions: () =>
    request<AuthOptions>("/api/v1/auth/options", {
      workspace: false,
      identity: false,
    }),
  accountIdentity: () =>
    request<{ account: SignedInAccount }>("/api/v1/auth/me"),
  accountSecurity: () =>
    request<AccountSecurity>("/api/v1/auth/account/security", {
      workspace: false,
    }),
  saveAccountPassword: (body: {
    username?: string;
    new_password: string;
    current_password?: string;
  }) =>
    request<void>("/api/v1/auth/account/password", {
      method: "PUT",
      body,
      workspace: false,
    }),
  linkAccountSSO: (current_password: string) =>
    request<{ login_url: string }>("/api/v1/auth/account/oidc-link", {
      method: "POST",
      body: { current_password },
      workspace: false,
    }),
  askModels: () =>
    request<{
      default_model: string;
      external_models: string[];
      models: string[];
      external: boolean;
      host: string;
    }>("/api/v1/ai/ask-models"),
  notifications: (cursor?: string) =>
    request<NotificationFeed>(
      "/api/v1/notifications" +
        (cursor ? `?${new URLSearchParams({ cursor })}` : ""),
    ),
  followSpace: (following: boolean) =>
    request<{ following: boolean }>("/api/v1/notifications/follow", {
      method: "PUT",
      body: { following },
    }),
  readNotification: (id: string) =>
    request<void>(`/api/v1/notifications/${segment(id)}/read`, {
      method: "POST",
    }),
  workspaces: () =>
    request<{ workspaces: Workspace[]; active_workspace_id: string }>(
      "/api/v1/workspaces",
    ),
  createWorkspace: (name: string) =>
    request<Workspace>("/api/v1/workspaces", {
      method: "POST",
      body: { name },
    }),
  workspaceMembers: (id: string) =>
    request<{ members: AccessGrant[] }>(
      `/api/v1/workspaces/${segment(id)}/members`,
    ),
  addWorkspaceMember: (
    id: string,
    account: string,
    role: "editor" | "viewer",
  ) =>
    request(`/api/v1/workspaces/${segment(id)}/members`, {
      method: "POST",
      body: { ...recipient(account), role },
    }),
  changeWorkspaceMemberRole: (
    id: string,
    userId: string,
    role: "editor" | "viewer",
  ) =>
    request<void>(
      `/api/v1/workspaces/${segment(id)}/members/${segment(userId)}`,
      {
        method: "PATCH",
        body: { role },
      },
    ),
  removeWorkspaceMember: (id: string, userId: string) =>
    request(`/api/v1/workspaces/${segment(id)}/members/${segment(userId)}`, {
      method: "DELETE",
    }),
  noteShares: (id: string) =>
    request<{ shares: AccessGrant[] }>(`/api/v1/notes/${segment(id)}/shares`),
  shareNote: (
    id: string,
    account: string,
    role: "editor" | "viewer",
    expires_at?: string | null,
  ) =>
    request(`/api/v1/notes/${segment(id)}/shares`, {
      method: "POST",
      body: {
        ...recipient(account),
        role,
        ...(expires_at ? { expires_at } : {}),
      },
    }),
  changeNoteShareRole: (
    id: string,
    userId: string,
    role: "editor" | "viewer",
  ) =>
    request<void>(`/api/v1/notes/${segment(id)}/shares/${segment(userId)}`, {
      method: "PATCH",
      body: { role },
    }),
  unshareNote: (id: string, userId: string) =>
    request(`/api/v1/notes/${segment(id)}/shares/${segment(userId)}`, {
      method: "DELETE",
    }),
  sharedNotes: (cursor?: string) =>
    request<{
      notes: Pick<
        SharedNote,
        | "id"
        | "title"
        | "updated_at"
        | "workspace_id"
        | "shared_by"
        | "share_role"
      >[];
      next_cursor?: string | null;
    }>(
      "/api/v1/shared-notes" +
        (cursor ? `?${new URLSearchParams({ cursor })}` : ""),
    ),
  sharedNote: (id: string, workspaceId?: string) =>
    request<SharedNote>(
      `/api/v1/shared-notes/${segment(id)}${workspaceId ? `?${new URLSearchParams({ workspace_id: workspaceId })}` : ""}`,
    ),
  leaveSharedNote: (id: string, workspaceId: string) =>
    request<void>(
      `/api/v1/shared-notes/${segment(id)}?${new URLSearchParams({ workspace_id: workspaceId })}`,
      { method: "DELETE" },
    ),
  updateSharedNote: (
    id: string,
    body: string,
    version: number,
    workspaceId?: string,
    key?: string,
  ) =>
    request<SharedNote>(
      `/api/v1/shared-notes/${segment(id)}${workspaceId ? `?${new URLSearchParams({ workspace_id: workspaceId })}` : ""}`,
      {
        method: "PATCH",
        headers: key ? { "Idempotency-Key": key } : undefined,
        body: { body, version },
      },
    ),
  login: (password: string, username?: string) =>
    request<void>("/api/v1/auth/login", {
      method: "POST",
      workspace: false,
      body: username === undefined ? { password } : { username, password },
      identity: false,
    }),
  register: (username: string, password: string) =>
    request<void>("/api/v1/auth/register", {
      method: "POST",
      body: { username, password },
      workspace: false,
      identity: false,
    }),
  setup: (code: string, password: string) =>
    result<void>(
      generatedClient.POST("/api/v1/setup", { body: { code, password } }),
    ),
  logout: () => result<void>(generatedClient.POST("/api/v1/auth/logout")),
  notes: (filters: NoteFilters = {}, signal?: AbortSignal) => {
    const { archived, trashed, ...query } = filters;
    return result<NotePage>(
      generatedClient.GET("/api/v1/notes", {
        params: {
          query: {
            ...query,
            view: trashed
              ? "trash"
              : archived
                ? "archive"
                : (query.view ?? "timeline"),
            render: "html",
          },
        },
        signal,
      }),
    );
  },
  note: (id: string, signal?: AbortSignal) =>
    result<NoteDetail>(
      generatedClient.GET("/api/v1/notes/{id}", {
        params: { path: { id }, query: { render: "html" } },
        signal,
      }),
    ),
  createNote: (
    body: string,
    key: string,
    decision_journal?: DecisionFields,
    privateNote = false,
  ) =>
    result<Note>(
      generatedClient.POST("/api/v1/notes", {
        params: { header: { "idempotency-key": key } },
        body: {
          body,
          private: privateNote,
          source: { kind: "web" },
          decision_journal,
        },
        signal: AbortSignal.timeout(SAVE_TIMEOUT),
      }),
    ),
  updateNote: (id: string, body: string, version: number, key?: string) =>
    result<Note>(
      generatedClient.PATCH("/api/v1/notes/{id}", {
        params: { path: { id }, header: { "if-match": `"${version}"` } },
        headers: key ? { "Idempotency-Key": key } : undefined,
        body: { body },
        signal: AbortSignal.timeout(SAVE_TIMEOUT),
      }),
    ),
  adoptNote: (id: string, version: number) =>
    result<Note>(
      generatedClient.POST("/api/v1/notes/{id}/adopt", {
        params: { path: { id } },
        body: { base_version: version },
      }),
    ),
  flags: (id: string, body: Flags, expected?: number) =>
    result<Note>(
      generatedClient.POST("/api/v1/notes/{id}/flags", {
        params: { path: { id }, query: { expected_version: expected } },
        body,
      }),
    ),
  trashPreview: () =>
    request<{ count: number; revision: string }>("/api/v1/trash/preview"),
  emptyTrash: (revision: string) =>
    request<{ deleted: number }>("/api/v1/trash/empty", {
      method: "POST",
      body: { revision },
    }),
  deleteNote: (id: string) =>
    result<void>(
      generatedClient.DELETE("/api/v1/notes/{id}", {
        params: { path: { id } },
      }),
    ),
  search: async (
    q: string,
    filters: SearchFilters = {},
    signal?: AbortSignal,
  ) => {
    if (signal) {
      // A render can drop and reattach a search observer in the same turn.
      // Avoid dispatching the discarded keyword and hybrid searches.
      const generation = requestGeneration();
      await Promise.resolve();
      signal.throwIfAborted();
      assertCurrentRequest(generation);
    }
    return result<SearchPage>(
      generatedClient.GET("/api/v1/search", {
        params: { query: { q, ...filters, render: "html" } },
        signal,
      }),
    );
  },
  labels: () => request<{ labels: Label[]; total: number }>("/api/v1/labels"),
  history: (id: string) =>
    request<Revision[]>(`/api/v1/notes/${segment(id)}/revisions`),
  restoreRevision: (id: string, version: number, expected_version: number) =>
    request<Note>(`/api/v1/notes/${segment(id)}/revisions/${version}/restore`, {
      method: "POST",
      body: { expected_version },
    }),
  renameLabel: (from: string, to: string, expected_revision?: string) =>
    request<{ rewritten: number }>("/api/v1/labels/rename", {
      method: "POST",
      body: { from, to, ...(expected_revision ? { expected_revision } : {}) },
    }),
  deleteLabel: (path: string, expected_revision?: string) =>
    request<{ rewritten: number }>("/api/v1/labels/remove", {
      method: "POST",
      body: { path, ...(expected_revision ? { expected_revision } : {}) },
    }),
  manifest: () => request<Manifest>("/api/v1/plugins/manifest"),
  ai: () => request<AIStatus>("/api/v1/ai"),
  aiModels: () => request<AIModelInventory>("/api/v1/ai/models"),
  saveAIModels: (body: { revision: string; selections: AIModelSelections }) =>
    request<AIStatus>("/api/v1/ai/models", { method: "PUT", body }),
  checkAI: () =>
    request<{ health: AIHealth[]; refresh_error?: string }>(
      "/api/v1/ai/check",
      { method: "POST" },
    ),
  reindexAI: () =>
    request<{ indexing: VectorStatus }>("/api/v1/ai/reindex", {
      method: "POST",
      body: { drop: false },
    }),
  saveAIRoute: (id: string, body: Partial<Record<AICapability, string>>) =>
    request(`/api/v1/plugins/${segment(id)}/ai-route`, { method: "PUT", body }),
  pluginPanel: (id: string, noteId: string, signal?: AbortSignal) =>
    request(
      `/api/v1/plugins/${segment(id)}/panel?${new URLSearchParams({ note_id: noteId })}`,
      { signal },
    ),
  catalog: () => request<PluginCatalog>("/api/v1/plugins"),
  pluginSettings: (id: string) =>
    request<{
      schema: Schema;
      values: Args;
      secrets: Record<string, { set: boolean; source: string }>;
    }>(`/api/v1/plugins/${segment(id)}/settings`),
  savePluginSettings: (id: string, body: Args) =>
    request(`/api/v1/plugins/${segment(id)}/settings`, { method: "PUT", body }),
  enablePlugin: (id: string, permissions: string[], review_token?: string) =>
    request<Plugin>(`/api/v1/plugins/${segment(id)}/enable`, {
      method: "POST",
      body: { permissions, review_token },
    }),
  disablePlugin: (id: string) =>
    request<Plugin>(`/api/v1/plugins/${segment(id)}/disable`, {
      method: "POST",
    }),
  deletePluginData: (id: string) =>
    request<void>(`/api/v1/plugins/${segment(id)}/data`, { method: "DELETE" }),
  command: (
    id: string,
    command: string,
    body: Args = {},
    signal?: AbortSignal,
  ) =>
    request(`/api/v1/plugins/${segment(id)}/commands/${segment(command)}`, {
      method: "POST",
      body,
      signal,
    }),
  pluginRoute: (
    id: string,
    path: string,
    method: RequestOptions["method"] = "GET",
    args: Args = {},
  ) => {
    const endpoint = `/api/v1/plugins/${segment(id)}/${path.split("/").map(segment).join("/")}`;
    return request(
      method === "GET"
        ? `${endpoint}?${new URLSearchParams(Object.entries(args).map(([key, value]) => [key, String(value)]))}`
        : endpoint,
      { method, body: method === "GET" ? undefined : args },
    );
  },
  settings: () => request<Preferences>("/api/v1/settings"),
  saveSettings: (body: Partial<Preferences>) =>
    request<Preferences>("/api/v1/settings", { method: "PUT", body }),
  suggestions: (scope: "note" | "review" = "review", noteId?: string) =>
    request<{ suggestions: Suggestion[] }>(
      `/api/v1/suggestions?${new URLSearchParams({ scope, limit: String(REVIEW_LIMIT), ...(noteId ? { note_id: noteId } : {}) })}`,
    ),
  decideSuggestion: (
    id: string,
    decision: "accept" | "dismiss" | "undo",
    accepted_body?: string,
    reviewed_version?: number,
  ) =>
    request<SuggestionDecision>(
      `/api/v1/suggestions/${segment(id)}/${decision}`,
      {
        method: "POST",
        ...(accepted_body === undefined
          ? {}
          : { body: { accepted_body, reviewed_version } }),
      },
    ),
  credentials: () => request<Credential[]>("/api/v1/credentials"),
  createPairing: () =>
    request<PairingCode>("/api/v1/auth/pairing", { method: "POST" }),
  createToken: (body: TokenInput) =>
    request<{ id: string; token: string }>("/api/v1/tokens", {
      method: "POST",
      body,
    }),
  revokeCredential: (id: string) =>
    request<void>(`/api/v1/credentials/${segment(id)}`, { method: "DELETE" }),
  changePassword: (password: string) =>
    request<void>("/api/v1/auth/password", {
      method: "PUT",
      body: { password },
    }),
  status: () => request<ServerStatus>("/api/v1/status"),
  retryJobs: (id: string) =>
    request<{ queued: number }>(`/api/v1/jobs/${segment(id)}/retry`, {
      method: "POST",
    }),
  exportNotes: async (signal?: AbortSignal, excludePrivate = false) => {
    const generation = requestGeneration();
    const response = await fetch(
      excludePrivate ? "/api/v1/export?exclude_private=true" : "/api/v1/export",
      {
        signal,
        credentials: "same-origin",
        cache: "no-store",
        headers: workspaceHeaders(),
      },
    );
    assertCurrentRequest(generation);
    await check(response, generation);
    return response;
  },
  changes: (
    cursor: string | undefined,
    plugins_rev: number,
    signal: AbortSignal,
  ) =>
    request<{ cursor: string; plugins_rev: number; changed: boolean }>(
      `/api/v1/changes/wait?${new URLSearchParams({ plugins_rev: String(plugins_rev), ...(cursor ? { cursor } : {}) })}`,
      { signal, timeout: FEED_TIMEOUT },
    ),
  uploadAttachment: async (file: File, signal?: AbortSignal) => {
    const generation = requestGeneration();
    const meta = await request<Meta>("/api/v1/meta", { signal });
    assertCurrentRequest(generation);
    signal?.throwIfAborted();
    const limit = meta.max_upload_bytes;
    const maximum =
      typeof limit === "number" &&
      Number.isSafeInteger(limit) &&
      limit >= 0 &&
      limit <= 1_000_000_000
        ? limit
        : 5_000_000;
    if (file.size > maximum)
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        t("api.this_file_is_too_large_the_server_accepts", {
          value1: (maximum / 1_000_000).toLocaleString(getLanguage(), {
            maximumFractionDigits: 6,
          }),
        }),
      );
    const form = new FormData();
    form.append("file", file);
    return request<Attachment>("/api/v1/attachments", {
      signal,
      method: "POST",
      body: form,
    }).then(rememberAttachmentMime);
  },
};
