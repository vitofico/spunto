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
it("keeps repeated tasks distinct by canonical source offsets", async () => {
  expect(renderedTasks(note).map((task) => task.offset)).toEqual([3, 14]);
  vi.spyOn(api, "note").mockResolvedValue(note as never);
  const update = vi
    .spyOn(api, "updateNote")
    .mockResolvedValue({ ...note, version: 3 });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskRows notes={[note]} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getAllByRole("checkbox")[1]);
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith("one", "- [ ] same\n- [x] same", 2),
  );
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
      <TaskRows notes={[note]} />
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
