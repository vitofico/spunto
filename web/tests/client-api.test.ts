import { afterEach, expect, it, vi } from "vitest";
import { api, request } from "../src/lib/api";
import { invalidateRequests } from "../src/lib/identity";
import { ApiError } from "../src/lib/errors";
import { DraftController } from "../src/lib/drafts";
afterEach(() => vi.restoreAllMocks());
it("uses generated create contract, same-origin cookies and a stable idempotency header", async () => {
  const calls: Request[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      calls.push(input as Request);
      return new Response(
        JSON.stringify({ id: "id", body: "draft", version: 1 }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
  const key = "00000000-0000-4000-8000-000000000001";
  await api.createNote("draft", key);
  expect(calls[0].credentials).toBe("same-origin");
  expect(calls[0].headers.get("Idempotency-Key")).toBe(key);
  expect(await calls[0].json()).toEqual({
    body: "draft",
    private: false,
    source: { kind: "web" },
  });
  await api.createNote("decided", key, {});
  await api.createNote("private capture", key, undefined, true);
  expect(await calls[2].json()).toMatchObject({
    private: true,
    body: "private capture",
  });
  expect(await calls[1].json()).toEqual({
    body: "decided",
    private: false,
    source: { kind: "web" },
    decision_journal: {},
  });
  vi.unstubAllGlobals();
});
it("sends the edited version and never puts note text in a URL", async () => {
  const calls: Request[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      calls.push(input as Request);
      return new Response(
        JSON.stringify({ id: "id", body: "private draft", version: 4 }),
        { headers: { "Content-Type": "application/json" } },
      );
    }),
  );
  await api.updateNote("id", "private draft", 3);
  expect(calls[0].headers.get("If-Match")).toBe('"3"');
  expect(calls[0].url).not.toContain("private");
  const key = "00000000-0000-4000-8000-000000000001";
  await api.updateNote("id", "retry", 3, key);
  expect(calls[1].headers.get("Idempotency-Key")).toBe(key);
  await api.flags("id", { trashed: true }, 5);
  expect(new URL(calls[2].url).searchParams.get("expected_version")).toBe("5");
  vi.unstubAllGlobals();
});
it("uses multipart upload and leaves the boundary to the browser", async () => {
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ max_upload_bytes: 20_000_000 })),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "id",
          url: "/a/id",
          snippet: "![photo](/a/id)",
          mime: "image/png",
          size: 3,
        }),
        { headers: { "Content-Type": "application/json" } },
      ),
    );
  const file = new File(["png"], "photo.png", { type: "image/png" });
  await api.uploadAttachment(file);
  const options = fetcher.mock.calls[1][1]!;
  expect(options.body).toBeInstanceOf(FormData);
  expect((options.headers as Headers).has("Content-Type")).toBe(false);
  expect((options.body as FormData).get("file")).toBe(file);
});
it("checks the fresh configured upload cap before sending multipart bytes", async () => {
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (path) => {
      expect(path).toBe("/api/v1/meta");
      return new Response(JSON.stringify({ max_upload_bytes: 1_000_000 }));
    });
  const file = new File([new Uint8Array(1_000_001)], "synthetic.png", {
    type: "image/png",
  });
  await expect(api.uploadAttachment(file)).rejects.toThrow(
    "This file is too large. The server accepts files up to 1 MB.",
  );
  expect(fetcher).toHaveBeenCalledOnce();
});
it("uses the legacy decimal cap for absent or malformed resource facts", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch");
  const file = new File([new Uint8Array(5_000_001)], "synthetic.png", {
    type: "image/png",
  });
  for (const value of [undefined, "20000000", -1, 1.5, 1_000_000_001]) {
    fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ max_upload_bytes: value })),
    );
    await expect(api.uploadAttachment(file)).rejects.toBeInstanceOf(ApiError);
  }
  expect(fetcher).toHaveBeenCalledTimes(5);
});
it.each([0, 500000])(
  "honors the hosted account cap of %i bytes",
  async (limit) => {
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ max_upload_bytes: limit }));
    const file = new File([new Uint8Array(limit + 1)], "photo.png");
    await expect(api.uploadAttachment(file)).rejects.toThrow(
      "This file is too large",
    );
    expect(fetcher).toHaveBeenCalledOnce();
  },
);
it("rejects external or traversing endpoint paths without sending credentials", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch");
  for (const path of [
    "https://evil.invalid/api/v1/notes",
    "//evil.invalid/api/v1/notes",
    "/api/v1/../notes",
  ])
    await expect(request(path)).rejects.toBeInstanceOf(ApiError);
  expect(fetcher).not.toHaveBeenCalled();
});
it("lists provider models and saves versioned choices through the workspace API", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response(JSON.stringify({ profiles: [] }), {
        headers: { "Content-Type": "application/json" },
      }),
  );
  await api.aiModels();
  expect(fetcher.mock.calls[0][0]).toBe("/api/v1/ai/models");
  const choices = {
    revision: "synthetic-revision",
    selections: { embed: { profile: "local", model: "fixture-embedding-v2" } },
  };
  await api.saveAIModels(choices);
  expect(fetcher.mock.calls[1][0]).toBe("/api/v1/ai/models");
  const options = fetcher.mock.calls[1][1]!;
  expect(options.method).toBe("PUT");
  expect(options.credentials).toBe("same-origin");
  expect(JSON.parse(options.body as string)).toEqual(choices);
});
it("keeps the client's sentence for draft and sign-in codes, never the raw body", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        code: "version_conflict",
        detail: "password and note secrets",
        conflict_id: "00000000-0000-4000-8000-000000000002",
      }),
      { status: 409, headers: { "Content-Type": "application/problem+json" } },
    ),
  );
  const error = await request("/api/v1/notes/id", {
    method: "PATCH",
    body: { body: "secret" },
  }).catch((error) => error);
  if (!(error instanceof ApiError))
    throw new Error("Expected sanitized API error");
  expect(error.message).not.toContain("secrets");
  expect(error.conflictId).toBe("00000000-0000-4000-8000-000000000002");
  expect(error.retryable).toBe(false);
});
it("claims a saved conflict copy only when the server names one", () => {
  const copy = "00000000-0000-4000-8000-000000000002";
  expect(new ApiError(409, "version_conflict", copy, "Detail").message).toMatch(
    /conflict copy/,
  );
  expect(
    new ApiError(409, "version_conflict", undefined, "This pack changed.")
      .message,
  ).toBe("This pack changed.");
  expect(new ApiError(409, "version_conflict").message).toBe(
    "This changed since you opened it.",
  );
});

it("shows a problem document's detail, but not a detail from any other body", async () => {
  const fail = (headers: Record<string, string>) =>
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: "forbidden",
          detail: "Viewers can't change this space's notes.",
        }),
        { status: 403, headers },
      ),
    );
  fail({ "Content-Type": "application/problem+json" });
  const problem = (await request("/api/v1/notes/id").catch(
    (error) => error,
  )) as ApiError;
  expect(problem.message).toBe("Viewers can't change this space's notes.");
  fail({ "Content-Type": "application/json" });
  const proxy = (await request("/api/v1/notes/id").catch(
    (error) => error,
  )) as ApiError;
  expect(proxy.message).toBe("This action is not permitted.");
});

it("names an unreachable server and carries the back-off from Retry-After", async () => {
  vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(
    new TypeError("Failed to fetch"),
  );
  const offline = (await request("/api/v1/notes").catch(
    (error) => error,
  )) as ApiError;
  expect(offline.message).toMatch(/^Can’t reach the server/);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(JSON.stringify({ code: "rate_limited", detail: "Wait." }), {
      status: 429,
      headers: {
        "Content-Type": "application/problem+json",
        "Retry-After": "4",
      },
    }),
  );
  const limited = (await request("/api/v1/auth/login", {
    method: "POST",
    body: { password: "x" },
  }).catch((error) => error)) as ApiError;
  expect(limited.code).toBe("rate_limited");
  expect(limited.retryAfter).toBe(4);
});

it("normalizes embedded note plugin IDs and nested slip notes consistently", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        slip: {
          note: {
            id: "n",
            body: "b",
            version: 1,
            suggestions: [{ id: "s", plugin_id: "labels", status: "pending" }],
            annotations: [
              {
                plugin_id: "tasks",
                kind: "meta",
                payload: { type: "text", text: "1 of 2" },
              },
            ],
          },
        },
      }),
      { headers: { "Content-Type": "application/json" } },
    ),
  );
  const { slip } = await request<{
    slip: { note: import("../src/lib/types").Note };
  }>("/api/v1/slip");
  expect(slip.note.suggestions[0].plugin).toBe("labels");
  expect(slip.note.annotations[0].plugin).toBe("tasks");
  expect(slip.note.annotations[0].id).toBe("tasks/n/meta");
});

it("submits a shared edit operation key and keeps explicit filtered exports separate", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response(JSON.stringify({ version: 4 }), {
        headers: {
          "Content-Type": "application/json",
          "X-Spunto-Missing-Attachments": "1",
          "X-Spunto-Excluded-Private": "2",
        },
      }),
  );
  const key = "00000000-0000-4000-8000-000000000001";
  await api.updateSharedNote("id", "body", 3, "space", key);
  expect(
    new Headers(fetcher.mock.calls[0][1]?.headers).get("Idempotency-Key"),
  ).toBe(key);
  const result = await api.exportNotes(undefined, true);
  expect(fetcher.mock.calls[1][0]).toBe("/api/v1/export?exclude_private=true");
  expect(result.headers.get("X-Spunto-Missing-Attachments")).toBe("1");
  expect(result.headers.get("X-Spunto-Excluded-Private")).toBe("2");
  await api.exportNotes();
  expect(fetcher.mock.calls[2][0]).toBe("/api/v1/export");
  await api.restoreRevision("id", 1, 4);
  expect(fetcher.mock.calls[3][0]).toBe("/api/v1/notes/id/revisions/1/restore");
  expect(JSON.parse(String(fetcher.mock.calls[3][1]?.body))).toEqual({
    expected_version: 4,
  });
});

it("drops a superseded search before dispatch but still sends its replacement", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ hits: [] }), {
      headers: { "Content-Type": "application/json" },
    }),
  );
  const controller = new AbortController();
  const first = api.search("query", {}, controller.signal);
  controller.abort();
  const second = api.search("query");
  await expect(first).rejects.toThrow();
  await expect(second).resolves.toEqual({ hits: [] });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("never dispatches a queued search under a replacement identity", async () => {
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected request"));
  const pending = api.search("query", {}, new AbortController().signal);
  invalidateRequests();
  await expect(pending).rejects.toMatchObject({ code: "identity_changed" });
  expect(fetcher).not.toHaveBeenCalled();
});

it("asks Review for the most suggestions the server returns", async () => {
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ suggestions: [] }));
  await api.suggestions("review");
  const url = new URL(String(fetcher.mock.calls[0][0]), "http://localhost");
  expect(url.searchParams.get("limit")).toBe("500");
});

/** A half-open connection: it settles only when its signal gives up. */
function hangingFetch() {
  const limits = new Map<number, AbortController>();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((limit) => {
    const controller = new AbortController();
    limits.set(limit, controller);
    return controller.signal;
  });
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(
    (input, init) =>
      new Promise((_, reject) => {
        const signal = (input instanceof Request ? input : init)!.signal!;
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  return {
    fetcher,
    expire: (limit: number) =>
      limits.get(limit)!.abort(new DOMException("Too slow", "TimeoutError")),
  };
}

it("gives up a hung save and sends the same draft again with its key", async () => {
  const { fetcher, expire } = hangingFetch();
  const key = "00000000-0000-4000-8000-000000000001";
  const draft = new DraftController(
    { getItem: () => null, setItem() {}, removeItem() {} },
    "draft",
    { create: api.createNote, update: api.updateNote },
    { id: "note", body: "before", version: 3 },
    () => key,
  );
  draft.setBody("after");
  const first = draft.save();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  expire(30000);
  await first;
  expect(draft.getSnapshot()).toMatchObject({
    body: "after",
    dirty: true,
    state: "error",
    error: { status: 0, retryable: true },
  });
  void draft.saveAutomatically();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  for (const [input] of fetcher.mock.calls)
    expect((input as Request).headers.get("Idempotency-Key")).toBe(key);
});

it("reports a silent change feed as unreachable, but a caller's abort as its own", async () => {
  const { expire } = hangingFetch();
  const silent = api.changes(undefined, 0, new AbortController().signal);
  expire(40000);
  await expect(silent).rejects.toMatchObject({ status: 0, retryable: true });
  const caller = new AbortController();
  const stopped = api.changes(undefined, 0, caller.signal);
  caller.abort();
  await expect(stopped).rejects.toMatchObject({ name: "AbortError" });
});
