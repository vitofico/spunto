import CommandResult from "../src/features/CommandResult";
import { StrictMode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AskConversation from "../src/features/AskConversation";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import { askContinuation } from "../src/features/askConversationData";

const answer = (
  turn = 1,
  text = "First answer",
  conversation = "temporary",
) => ({
  ui: 1,
  items: [
    { type: "markdown", text },
    { type: "notes", ids: ["source"] },
    {
      type: "command",
      id: "save-answer",
      title: "Save as note",
      args: { answer_id: `answer-${turn}` },
    },
    {
      type: "command",
      id: "ask",
      title: "Ask a follow-up",
      args: { conversation_id: conversation, after_turn: turn },
    },
    {
      type: "command",
      id: "clear-conversation",
      title: "Clear conversation",
      args: { conversation_id: conversation },
    },
  ],
});
let client: QueryClient;
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(["manifest"], {
    ui: 1,
    plugins_rev: 1,
    plugins: [
      {
        id: "ask",
        name: "Ask",
        state: "enabled",
        position: 1,
        contributes: {
          commands: [
            { id: "ask", title: "Ask your notes", where: ["palette"] },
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
  vi.spyOn(api, "note").mockResolvedValue({
    id: "source",
    title: "Source note",
  } as never);
  vi.spyOn(api, "command").mockImplementation(
    async (_plugin, _command, args) =>
      args?.start === true ? answer(0, "", "allocated") : {},
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});
const wrap = (node: React.ReactNode) => (
  <QueryClientProvider client={client}>{node}</QueryClientProvider>
);
const open = () =>
  render(wrap(<AskConversation value={answer()} question="First question?" />));
const send = (question = "What happens next?") => {
  fireEvent.change(screen.getByLabelText("Your message"), {
    target: { value: question },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
};
it("adopts a first response, appends follow-ups and keeps explicit saving on its turn", async () => {
  const request = vi
    .spyOn(api, "request")
    .mockResolvedValue(answer(2, "Second answer"));
  vi.mocked(api.command).mockResolvedValue({
    ui: 1,
    items: [{ type: "notes", ids: ["saved-note"] }],
  });
  render(
    wrap(
      <CommandResult
        value={answer()}
        origin={{
          plugin: "ask",
          command: "ask",
          args: { question: "First question?" },
        }}
      />,
    ),
  );
  await screen.findByLabelText("Your message");
  fireEvent.click(screen.getByRole("button", { name: "Save as note" }));
  expect(
    await screen.findByRole("button", { name: "Saved as note" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Open note" }).getAttribute("href"),
  ).toBe("/n/saved-note");
  send();
  await screen.findByText("Second answer");
  expect(screen.getByText("First answer")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Saved as note" })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Copy text" })).toHaveLength(2);
  expect(screen.getAllByRole("list")).toHaveLength(2);
  expect(request).toHaveBeenCalledWith(
    "/api/v1/plugins/ask/commands/ask",
    expect.objectContaining({
      body: {
        question: "What happens next?",
        conversation_id: "temporary",
        after_turn: 1,
      },
      signal: expect.any(AbortSignal),
    }),
  );
  expect(api.command).toHaveBeenCalledWith("ask", "save-answer", {
    answer_id: "answer-1",
  });
});
it("keeps the previous answer and submitted question after failure and retries the same turn", async () => {
  const request = vi
    .spyOn(api, "request")
    .mockRejectedValueOnce(new Error("Conversation expired"))
    .mockResolvedValueOnce(answer(2, "Recovered answer"));
  open();
  send();
  await screen.findByRole("alert");
  expect(screen.getByText("First answer")).toBeTruthy();
  expect(
    (screen.getByLabelText("Your message") as HTMLTextAreaElement).value,
  ).toBe("What happens next?");
  expect(
    screen.getByText(/start a new conversation if this one has expired/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Recovered answer");
  expect(request.mock.calls[0][1]?.body).toEqual(
    request.mock.calls[1][1]?.body,
  );
});
it("clears while pending, aborts, discards late output and starts without the old handle", async () => {
  let finish!: (value: unknown) => void;
  const request = vi
    .spyOn(api, "request")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve as typeof finish;
        }),
    )
    .mockResolvedValueOnce(answer(1, "New answer", "new-session"));
  open();
  send();
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => {
    finish(answer(2, "Discarded answer"));
  });
  expect(screen.queryByText("First answer")).toBeNull();
  expect(screen.queryByText("Discarded answer")).toBeNull();
  expect(api.command).toHaveBeenCalledWith("ask", "clear-conversation", {
    conversation_id: "temporary",
  });
  send("A new question?");
  await screen.findByText("New answer");
  expect(request.mock.calls[1][1]?.body).toEqual({
    question: "A new question?",
    conversation_id: "allocated",
    after_turn: 0,
  });
});
it("cleans up when closed and discards a late answer", async () => {
  let finish!: (value: unknown) => void;
  vi.spyOn(api, "request").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve as typeof finish;
      }),
  );
  const view = open();
  send();
  view.unmount();
  await act(async () => {
    finish(answer(2, "Late answer"));
  });
  expect(api.command).toHaveBeenCalledWith("ask", "clear-conversation", {
    conversation_id: "temporary",
  });
  expect(screen.queryByText("Late answer")).toBeNull();
});
it("discards messages when Ask is disabled", async () => {
  open();
  act(() => {
    client.setQueryData(["manifest"], {
      ui: 1,
      plugins_rev: 2,
      plugins: [{ id: "ask", state: "disabled" }],
    });
  });
  await waitFor(() => expect(screen.queryByText("First answer")).toBeNull());
  expect(
    (screen.getByLabelText("Your message") as HTMLTextAreaElement).disabled,
  ).toBe(true);
});
it("clears the allocated handle after closing a chat before its first answer", async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(api.command).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const request = vi.spyOn(api, "request");
  const view = render(wrap(<AskConversation value={undefined} />));
  send("What is the plan?");
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  view.unmount();
  await act(async () => {
    finish(answer());
  });
  expect(request).not.toHaveBeenCalled();
  expect(api.command).toHaveBeenCalledWith("ask", "clear-conversation", {
    conversation_id: "temporary",
  });
});
it("accepts only the closed continuation command with a nonnegative turn", () => {
  expect(askContinuation(answer())).toEqual({
    conversation_id: "temporary",
    after_turn: 1,
  });
  expect(
    askContinuation({
      type: "command",
      id: "ask",
      title: "Ask a follow-up",
      args: { conversation_id: "temporary", after_turn: -1 },
    }),
  ).toBeUndefined();
  expect(
    askContinuation({
      type: "command",
      id: "ask",
      title: "Ask a follow-up",
      args: { conversation_id: "temporary", after_turn: 1 },
      surprise: true,
    }),
  ).toBeUndefined();
});
it("shows a text-only Save refusal and leaves Save available instead of claiming success", async () => {
  vi.mocked(api.command).mockResolvedValueOnce({
    ui: 1,
    items: [
      { type: "text", text: "This answer expired. Ask again before saving." },
    ],
  });
  open();
  fireEvent.click(screen.getByRole("button", { name: "Save as note" }));
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "This answer expired. Ask again before saving.",
  );
  expect(screen.queryByRole("button", { name: "Saved as note" })).toBeNull();
  expect(
    (screen.getByRole("button", { name: "Save as note" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  expect(screen.getByText("First answer")).toBeTruthy();
});
it("clears a handle allocated after clearing and never sends its first question", async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(api.command).mockImplementation(async (_plugin, _command, args) =>
    args?.start === true
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : {},
  );
  const request = vi.spyOn(api, "request");
  open();
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  send("A fresh first question?");
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  await act(async () => {
    finish(answer(0, "", "late-allocated"));
  });
  expect(request).not.toHaveBeenCalled();
  expect(api.command).toHaveBeenCalledWith("ask", "clear-conversation", {
    conversation_id: "late-allocated",
  });
});
it("reuses the known initial handle when retrying a failed first message", async () => {
  vi.spyOn(api, "request")
    .mockRejectedValueOnce(new Error("Synthetic timeout"))
    .mockResolvedValueOnce(answer(1, "Recovered first answer", "allocated"));
  render(wrap(<AskConversation value={undefined} />));
  send("What is the plan?");
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Recovered first answer");
  expect(
    vi.mocked(api.command).mock.calls.filter((call) => call[2]?.start === true),
  ).toHaveLength(1);
});

it("keeps an adopted handle and per-answer Save alive through StrictMode's effect rehearsal, then clears on real unmount", async () => {
  vi.mocked(api.command).mockResolvedValue({
    ui: 1,
    items: [{ type: "notes", ids: ["saved-in-strict-mode"] }],
  });
  const view = render(
    wrap(
      <StrictMode>
        <AskConversation value={answer()} question="First question?" />
      </StrictMode>,
    ),
  );
  await act(async () => {});
  expect(api.command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save as note" }));
  expect(
    await screen.findByRole("button", { name: "Saved as note" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Open note" }).getAttribute("href"),
  ).toBe("/n/saved-in-strict-mode");
  expect(api.command).toHaveBeenCalledExactlyOnceWith("ask", "save-answer", {
    answer_id: "answer-1",
  });
  await act(async () => {
    view.unmount();
  });
  expect(api.command).toHaveBeenLastCalledWith("ask", "clear-conversation", {
    conversation_id: "temporary",
  });
});

it("retries a failed first question with the same model and locality", async () => {
  const manifest = client.getQueryData<
    Awaited<ReturnType<typeof api.manifest>>
  >(["manifest"])!;
  client.setQueryData(["manifest"], {
    ...manifest,
    plugins: manifest.plugins.map((p) => ({ ...p, version: "1.2.0" })),
  });
  vi.spyOn(api, "askModels").mockResolvedValue({
    models: ["default", "offline"],
    default_model: "default",
    external: true,
    external_models: ["default"],
    host: "models.example.org",
  });
  vi.spyOn(api, "catalog").mockResolvedValue({ plugins: [], plugins_rev: 1 });
  const request = vi
    .spyOn(api, "request")
    .mockRejectedValue(new Error("Unavailable"));
  render(wrap(<AskConversation value={undefined} page />));
  const model = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "Chat model",
  });
  fireEvent.change(model, { target: { value: "offline" } });
  send("My question");
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(model.disabled).toBe(true);
  fireEvent.click(retry);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request.mock.calls[0][1]?.body).toMatchObject({
    question: "My question",
    chat_model: "offline",
    chat_model_local_only: true,
  });
  expect(request.mock.calls[1][1]?.body).toEqual(
    request.mock.calls[0][1]?.body,
  );
  await screen.findByRole("button", { name: "Try again" });
  const field = screen.getByLabelText("Your message") as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "Private follow-up" } });
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  expect(model.value).toBe("offline");
  expect(field.value).toBe("Private follow-up");
  expect(model.disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("button", { name: "Try again" });
  expect(request.mock.calls[2][1]?.body).toMatchObject({
    question: "Private follow-up",
    chat_model: "offline",
    chat_model_local_only: true,
  });
  fireEvent.change(field, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  expect(model.value).toBe("");
});

it("keeps copying available after the actual answer save deadline", async () => {
  const expired = {
    ...answer(),
    answer_save_expires_at: new Date(Date.now() - 1000).toISOString(),
  };
  render(wrap(<AskConversation value={expired} />));
  await screen.findByText(/Save availability expired/);
  expect(
    (screen.getByRole("button", { name: "Save as note" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    (screen.getByRole("button", { name: "Copy text" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
});

it("reuses a prompt without sending and keeps a new draft when resetting the thread", () => {
  const request = vi.spyOn(api, "request");
  open();
  fireEvent.click(screen.getByText("Message 1"));
  fireEvent.click(screen.getByRole("button", { name: "Reuse message" }));
  const field = screen.getByLabelText("Your message") as HTMLTextAreaElement;
  expect(field.value).toBe("First question?");
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: "A draft" } });
  fireEvent.click(screen.getByText("Message 1"));
  expect(
    (screen.getByRole("button", { name: "Reuse message" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  expect(field.value).toBe("A draft");
  expect(request).not.toHaveBeenCalled();
});
it("counts trimmed code points, preserves Return and submits with Control+Enter", async () => {
  const request = vi
    .spyOn(api, "request")
    .mockResolvedValueOnce(answer(2, "Next answer"));
  open();
  const field = screen.getByLabelText("Your message");
  const long = "💡".repeat(500);
  fireEvent.change(field, { target: { value: " " + long + "a " } });
  expect(screen.getByText(/Characters over the limit: 1/)).toBeTruthy();
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  fireEvent.change(field, { target: { value: " " + long + " " } });
  expect(screen.getByText("500 / 500")).toBeTruthy();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(request).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  await screen.findByText("Next answer");
  expect(request.mock.calls[0][1]?.body).toMatchObject({ question: long });
});
it("removes stale retry when a failed question is edited", async () => {
  vi.spyOn(api, "request").mockRejectedValueOnce(new Error("Failed"));
  open();
  send();
  await screen.findByRole("button", { name: "Try again" });
  fireEvent.change(screen.getByLabelText("Your message"), {
    target: { value: "A changed question" },
  });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("refreshes the allowance after an answer and leaves note lists alone", async () => {
  vi.spyOn(api, "request").mockResolvedValue(answer(2, "Second answer"));
  const invalidate = vi.spyOn(client, "invalidateQueries");
  open();
  send();
  await screen.findByText("Second answer");
  expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
    ["ai-estimate"],
  ]);
});

it("shows the failure, not the previous answer, when a follow-up fails on the Ask page", async () => {
  vi.spyOn(api, "request").mockRejectedValue(new Error("Unavailable"));
  render(
    wrap(<AskConversation value={answer()} question="First question?" page />),
  );
  const scroll = vi.mocked(Element.prototype.scrollIntoView);
  send();
  const alert = await screen.findByRole("alert");
  expect(scroll.mock.contexts.at(-1)).toBe(alert);
});
it.each([
  ["ask_conversation_expired", "That conversation expired."],
  ["ask_conversation_changed", "The conversation changed."],
])(
  "offers a new conversation instead of a retry that can't work after %s",
  async (code, detail) => {
    const request = vi
      .spyOn(api, "request")
      .mockRejectedValueOnce(new ApiError(409, code, undefined, detail))
      .mockResolvedValueOnce(answer(1, "Fresh answer", "allocated"));
    open();
    send();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(detail);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(
      within(alert).getByRole("button", { name: "New conversation" }),
    );
    const field = screen.getByLabelText("Your message") as HTMLTextAreaElement;
    expect(field.value).toBe("What happens next?");
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Fresh answer");
    expect(request.mock.calls[1][1]?.body).toMatchObject({
      conversation_id: "allocated",
      after_turn: 0,
    });
  },
);
it("says an answer is being written and keeps the composer focused", async () => {
  let finish!: (value: unknown) => void;
  vi.spyOn(api, "request").mockImplementationOnce(
    () => new Promise((resolve) => (finish = resolve as typeof finish)),
  );
  open();
  const field = screen.getByLabelText("Your message") as HTMLTextAreaElement;
  field.focus();
  fireEvent.change(field, { target: { value: "Why?" } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  expect(screen.getByText("Writing an answer…")).toBeTruthy();
  expect(field.disabled).toBe(false);
  expect(field.readOnly).toBe(true);
  // This server can't drop a single question.
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  await act(async () => finish(answer(2, "Second answer")));
  expect(document.activeElement).toBe(field);
  expect(field.readOnly).toBe(false);
});
it("stops one question, keeps the conversation and asks the next from its current turn", async () => {
  client.setQueryData(["manifest"], (prior: { plugins: object[] }) => ({
    ...prior,
    plugins: prior.plugins.map((p) => ({ ...p, version: "1.4.0" })),
  }));
  let finish!: (value: unknown) => void;
  const request = vi
    .spyOn(api, "request")
    .mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve as typeof finish)),
    )
    .mockResolvedValueOnce(answer(3, "Next answer"));
  vi.mocked(api.command).mockResolvedValue(answer(2, ""));
  open();
  send("A mistyped question");
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  const field = screen.getByLabelText("Your message") as HTMLTextAreaElement;
  await waitFor(() => expect(field.value).toBe("A mistyped question"));
  expect(document.activeElement).toBe(field);
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => finish(answer(2, "Late answer")));
  expect(screen.queryByText("Late answer")).toBeNull();
  expect(screen.getByText("First answer")).toBeTruthy();
  expect(api.command).toHaveBeenCalledExactlyOnceWith(
    "ask",
    "clear-conversation",
    { conversation_id: "temporary", stop: true },
  );
  send("The right question");
  await screen.findByText("Next answer");
  expect(request.mock.calls[1][1]?.body).toMatchObject({
    conversation_id: "temporary",
    after_turn: 2,
  });
});
it("shows and copies only the answer, and says when copying failed", async () => {
  const value = answer();
  value.items.splice(2, 0, {
    type: "text",
    text: "Save as note is available for 15 minutes.",
  } as never);
  // The transport adds these beside the vocabulary items.
  const response = {
    ...value,
    answer_save_expires_at: new Date(Date.now() + 60_000).toISOString(),
    retrieval: { semantic: "available" },
  };
  const write = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: write } });
  vi.useFakeTimers();
  try {
    render(wrap(<AskConversation value={response} />));
    expect(screen.getByText("First answer")).toBeTruthy();
    expect(screen.queryByText(/available for 15 minutes/)).toBeNull();
    expect(screen.getByText(/^Save available until/)).toBeTruthy();
    const copy = screen.getByRole("button", { name: "Copy text" });
    await act(async () => fireEvent.click(copy));
    expect(write).toHaveBeenCalledExactlyOnceWith("First answer");
    expect(copy.textContent).toBe("Copied");
    act(() => void vi.advanceTimersByTime(2000));
    expect(copy.textContent).toBe("Copy text");
    write.mockRejectedValue(new Error("denied"));
    await act(async () => fireEvent.click(copy));
    expect(copy.textContent).toBe("Copy text");
    expect(screen.getByText(/Couldn’t copy/)).toBeTruthy();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
