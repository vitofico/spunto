import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, it, expect, vi } from "vitest";
import TaskRows, { renderedTasks } from "../src/features/TaskRows";
import { ToastProvider } from "../src/components/core/Toast";
import { api } from "../src/lib/api";
import type { Note } from "../src/lib/types";
vi.mock("../src/lib/query", async (original) => ({
  ...(await original<typeof import("../src/lib/query")>()),
  useWorkspaceRole: () => "owner",
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const note = {
  id: "one",
  title: "Tasks",
  body: "- [ ] same\n- [ ] same",
  version: 2,
  html: '<ul><li><input data-checkbox-offset="3" type="checkbox">same</li><li><input data-checkbox-offset="14" type="checkbox">same</li></ul>',
} as Note;
it("ticks repeated tasks by their own source offset and offers Undo", async () => {
  expect(renderedTasks(note).map((task) => task.offset)).toEqual([3, 14]);
  vi.spyOn(api, "note").mockResolvedValue(note as never);
  const update = vi
    .spyOn(api, "updateNote")
    .mockImplementation(async (id, body, version) => ({
      ...note,
      id,
      body,
      version: version + 1,
    }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <TaskRows notes={[note]} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  const boxes = screen.getAllByRole<HTMLInputElement>("checkbox");
  const ticked = () => boxes.map((box) => box.checked);
  fireEvent.click(boxes[1]);
  await waitFor(() => expect(ticked()).toEqual([false, true]));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith("one", "- [ ] same\n- [x] same", 2),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  expect(ticked()).toEqual([false, true]);
  expect(update).toHaveBeenLastCalledWith("one", note.body, 3);
});
it("requires review if a source moved before toggling", async () => {
  vi.spyOn(api, "note").mockResolvedValue({
    ...note,
    body: "moved\n" + note.body,
    version: 3,
  } as never);
  const update = vi.spyOn(api, "updateNote");
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <TaskRows notes={[note]} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getAllByRole("checkbox")[0]);
  await screen.findByText(/changed.*Review/i);
  expect(update).not.toHaveBeenCalled();
});

it("uses the source line for a task outside a list", () => {
  expect(
    renderedTasks({
      ...note,
      body: "[ ] Pay rent",
      html: '<p><input type="checkbox" data-checkbox-offset="1"> Pay rent</p>',
    }),
  ).toEqual([{ offset: 1, text: "Pay rent" }]);
});
