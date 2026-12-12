import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useOwner } from "../lib/query";
import { listDrafts } from "../lib/drafts";
import { discardLocalDraft } from "../lib/editor";
import { t, useLanguage } from "../lib/i18n";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { useConfirm } from "../components/core/ConfirmDialog";
import { copyText } from "../features/copy";
import { useToast } from "../components/core/Toast";

export function draftPath(origin: string) {
  if (origin === "composer") return "/";
  if (origin.startsWith("composer:"))
    return "/l/" + encodeURIComponent(origin.slice(9));
  if (origin.startsWith("note:"))
    return "/n/" + encodeURIComponent(origin.slice(5));
  if (origin.startsWith("shared-note:")) {
    const [workspace, id] = origin.slice(12).split(":");
    return `/shared/n/${encodeURIComponent(id ?? "")}?workspace_id=${encodeURIComponent(workspace ?? "")}`;
  }
  return "/";
}
export default function Drafts() {
  useLanguage();
  const owner = useOwner();
  const [, refresh] = useState(0);
  const [confirm, dialog] = useConfirm();
  const toast = useToast();
  useDocumentTitle(t("drafts.title"));
  useEffect(() => {
    const changed = () => refresh((value) => value + 1);
    window.addEventListener("spunto:drafts", changed);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener("spunto:drafts", changed);
      window.removeEventListener("storage", changed);
    };
  }, []);
  let items: ReturnType<typeof listDrafts> = [];
  try {
    if (owner) items = listDrafts(localStorage, owner);
  } catch {
    /* A storage error is reported below. */
  }
  return (
    <>
      <h1>{t("drafts.title")}</h1>
      <p>{t("drafts.scope")}</p>
      {!items.length && <p>{t("drafts.empty")}</p>}
      {items.map(({ key, origin, draft }) => {
        const captures = [
          ...(draft.outbox ?? []),
          ...(draft.pending ? [draft.pending] : []),
          ...(draft.body.trim() ? [draft] : []),
          ...(draft.nextDrafts ?? []),
        ];
        const text = captures
          .map((capture) => capture.body)
          .join("\n\n---\n\n");
        return (
          <article className="entry" key={key}>
            <h2>
              {origin.startsWith("composer:")
                ? "#" + origin.slice(9)
                : origin === "composer"
                  ? t("app.new_note")
                  : t("drafts.note_edit")}
            </h2>
            <p>{text.slice(0, 240)}</p>
            {(draft.outbox?.length || draft.pending) && (
              <p role="status">{t("drafts.pending")}</p>
            )}
            <div className="row">
              <Link
                href={draftPath(origin)}
                state={{ draftSlot: key.split(":").at(-1) }}
              >
                {t("slots.open")}
              </Link>
              <button
                className="button"
                onClick={async () => {
                  toast.show({
                    message: t(
                      (await copyText(text))
                        ? "drafts.copied"
                        : "drafts.copy_failed",
                    ),
                  });
                }}
              >
                {t("drafts.copy")}
              </button>
              <button
                className="button danger"
                onClick={async () => {
                  if (
                    await confirm({
                      title: t("drafts.discard"),
                      body: t("drafts.discard_help"),
                      confirmLabel: t("writing.discard"),
                      danger: true,
                    })
                  ) {
                    discardLocalDraft(key);
                    refresh((value) => value + 1);
                  }
                }}
              >
                {t("writing.discard")}
              </button>
            </div>
          </article>
        );
      })}
      {dialog}
    </>
  );
}
