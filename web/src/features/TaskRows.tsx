import { useMemo } from "react";
import { useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { api } from "../lib/api";
import {
  invalidateContent,
  invalidateContentSoon,
  useWorkspaceRole,
} from "../lib/query";
import type { Note } from "../lib/types";
import { t } from "../lib/i18n";
import { toggleRenderedCheckbox } from "../components/core/NoteCard";
import { useToast } from "../components/core/Toast";
export function renderedTasks(note: Note) {
  const container = document.createElement("template");
  container.innerHTML = note.html ?? "";
  return [
    ...container.content.querySelectorAll<HTMLInputElement>(
      "input[data-checkbox-offset]",
    ),
  ].flatMap((box) => {
    const offset = Number(box.dataset.checkboxOffset);
    if (
      !Number.isInteger(offset) ||
      note.body[offset - 1] !== "[" ||
      note.body[offset + 1] !== "]" ||
      note.body[offset] !== " "
    )
      return [];
    const item = box.closest("li")?.cloneNode(true) as HTMLElement | undefined;
    item?.querySelectorAll("ul,ol,input").forEach((child) => child.remove());
    const line = note.body
      .slice(offset + 2)
      .split(/\r?\n/, 1)[0]
      ?.trim();
    return [
      {
        offset,
        text: item?.textContent?.trim() || line || t("tasks.untitled"),
      },
    ];
  });
}
export default function TaskRows({ notes }: { notes: Note[] }) {
  const role = useWorkspaceRole();
  const toast = useToast();
  const fail = (error: Error) => toast.show({ message: error.message });
  const groups = useMemo(
    () => notes.map((note) => ({ note, tasks: renderedTasks(note) })),
    [notes],
  );
  const update = useMutation({
    mutationFn: async ({ note, offset }: { note: Note; offset: number }) => {
      const latest = await api.note(note.id);
      if (latest.version !== note.version) throw new Error(t("tasks.changed"));
      const body = toggleRenderedCheckbox(latest.body, offset);
      if (body === latest.body) throw new Error(t("tasks.changed"));
      return api.updateNote(note.id, body, latest.version);
    },
    onSuccess: (saved, { offset }) =>
      toast.show({
        message: t("tasks.completed"),
        actionLabel: t("settingsplugins.undo"),
        onAction: () =>
          void api
            .updateNote(
              saved.id,
              toggleRenderedCheckbox(saved.body, offset),
              saved.version,
            )
            .catch(fail)
            .finally(invalidateContentSoon),
      }),
    onError: fail,
    // At once: another tick on this note is refused until its new version is here.
    onSettled: () => void invalidateContent(),
  });
  /** Ticked from the click until the refreshed list drops the task. */
  const ticked = (note: Note, offset: number) =>
    (update.isPending || update.isSuccess) &&
    update.variables.offset === offset &&
    update.variables.note.id === note.id &&
    update.variables.note.version === note.version;
  return (
    <>
      {groups.map(
        ({ note, tasks }) =>
          tasks.length > 0 && (
            <article
              className="entry"
              data-note-id={note.id}
              aria-busy={update.isPending || undefined}
              key={note.id}
            >
              <h2>
                <Link className="time" href={"/n/" + note.id}>
                  {note.title || t("vocabulary.untitled_note")}
                </Link>
              </h2>
              <ul>
                {tasks.map((task) => (
                  <li key={task.offset}>
                    <label>
                      <input
                        type="checkbox"
                        checked={ticked(note, task.offset)}
                        disabled={
                          role === "viewer" ||
                          update.isPending ||
                          ticked(note, task.offset)
                        }
                        onChange={() =>
                          update.mutate({ note, offset: task.offset })
                        }
                      />
                      {task.text}
                    </label>
                  </li>
                ))}
              </ul>
            </article>
          ),
      )}
    </>
  );
}
