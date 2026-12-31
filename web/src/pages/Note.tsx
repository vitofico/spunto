import { defaults, Reader } from "../components/core/Reader";
import { wordCount } from "../components/core/reading";
import styles from "../components/core/Reading.module.css";
import { getLanguage, t, useLanguage } from "../lib/i18n";
import { NotePanel } from "../features/NotePluginPanel";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import {
  useNote,
  useDraftEditor,
  useHistory,
  api,
  createIdempotencyKey,
  invalidateContent,
  type Note,
  type NoteDetail,
  type Revision,
  useBrowserOnline,
  useWorkspaceRole,
} from "../lib";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { NoteAudience } from "../features/NoteAudience";
import { ShareNote } from "../features/Collaboration";
import { Editor, sourceOffset } from "../components/core/Editor";
import { NoteDiff } from "../components/core/NoteDiff";
import {
  NoteBody,
  Provenance,
  failure,
  toggleRenderedCheckbox,
  useNoteFlag,
} from "../components/core/NoteCard";
import { Icon } from "../components/core/Icon";
import { NotFound } from "../components/core/NotFound";
import { Loading, LoadError } from "../components/core/PageState";
import { ApiError, isUnavailable } from "../lib/errors";
import { MoreMenu } from "../components/core/Menu";
import { DecisionNoteActions } from "../features/DecisionJournal";
import { NoteAcceptance } from "../features/NoteAcceptance";
import { useConfirm } from "../components/core/ConfirmDialog";
import { useToast } from "../components/core/Toast";
import { usePlugins, activePlugins, canRunOnNote } from "../features/Slots";
import SuggestionLine from "../features/SuggestionLine";
import { NoteTools } from "../features/NoteTools";
import { AppliedLabelChanges } from "../features/AppliedLabelChanges";
import { LinkedNotes, useNoteLinks } from "../features/LinkedNotes";
/** App marks whether the history entry before this one is inside Spunto. */
function cameFromApp() {
  try {
    return sessionStorage.getItem("spunto:in-app-nav") === "1";
  } catch {
    return false;
  }
}
/** The way back, named by where it goes: the previous in-app page, else All notes. */
function Back() {
  useLanguage();
  const inApp = cameFromApp();
  return (
    <Link
      href="/"
      className="button icon-button back"
      aria-label={inApp ? t("slots.back") : t("app.all_notes")}
      onClick={(event) => {
        if (!inApp) return;
        event.preventDefault();
        history.back();
      }}
    >
      <Icon name="back" />
    </Link>
  );
}
// Evidence numbers blank-line-separated Markdown paragraphs. A heading and
// prose on consecutive lines can render as two siblings within one paragraph.
export function relatedBlock(
  content: HTMLElement,
  body: string,
  paragraph: number,
  range?: [number, number],
) {
  const paragraphs = body.split(/\n\s*\n/);
  const source = paragraphs[paragraph - 1];
  if (!source) return;
  const [offset, length] = Array.isArray(range) ? range : [0, 0];
  const text =
    offset >= 0 && length > 0 ? source.slice(offset, offset + length) : source;
  const normalize = (s: string) =>
    s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[\s\p{P}\p{S}]+/gu, "");
  const target = normalize(text);
  const blocks = Array.from(content.children);
  if (target) {
    const matches = blocks.filter((block) =>
      normalize(block.textContent ?? "").includes(target),
    );
    if (matches.length === 1) return matches[0];
    const prior = paragraphs
      .slice(0, paragraph - 1)
      .filter((p) => normalize(p).includes(target)).length;
    if (matches[prior]) return matches[prior];
  }
  if (blocks.length === paragraphs.length) return blocks[paragraph - 1];
}
type Choice = { label: string; run: () => Promise<void>; primary?: boolean };
/** "Edited on two devices": the saved text against the other version, and three ways out. */
function Conflict({
  saved,
  mine,
  mineName,
  choices,
  loadError,
  onRetry,
}: {
  saved: string | null;
  mine: string;
  mineName: "yours" | "this copy";
  choices: Choice[];
  loadError?: string | null;
  onRetry?: () => void;
}) {
  useLanguage();
  const [comparing, setComparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <section
      className="notice conflict-notice"
      aria-label={t("note.edited_on_two_devices")}
    >
      <p>
        {t("note.edited_on_two_devices_both_versions_are_kept")}{" "}
        <button
          className="link-button"
          aria-expanded={comparing}
          onClick={() => setComparing(!comparing)}
        >
          {t("review.compare")}
        </button>
      </p>
      {comparing &&
        (saved === null ? (
          <p
            className={loadError ? "error" : "muted"}
            role={loadError ? "alert" : "status"}
          >
            {loadError ?? t("note.opening_the_saved_version")}{" "}
            {loadError && (
              <button className="button" onClick={onRetry}>
                {t("app.try_again")}
              </button>
            )}
          </p>
        ) : (
          <>
            <p className="diff-legend">
              <del>{t("note.only_in_the_saved_version")}</del>
              <ins>
                {t(
                  mineName === "yours"
                    ? "note.only_in_yours"
                    : "note.only_in_copy",
                )}
              </ins>
            </p>
            <NoteDiff before={saved} after={mine} />
            <div className="row">
              {choices.map((choice) => (
                <button
                  key={choice.label}
                  className={"button" + (choice.primary ? " primary" : "")}
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError(null);
                    try {
                      await choice.run();
                    } catch (reason) {
                      setError(
                        reason instanceof Error && !(reason instanceof ApiError)
                          ? reason.message
                          : failure(reason),
                      );
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          </>
        ))}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
function RevisionText({ body }: { body: string }) {
  const [open, setOpen] = useState(false);
  const words = useMemo(() => wordCount(body), [body]);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={styles.versionToggle}>
        {t("reading.full")} · {t("reading.words")}{" "}
        {words.toLocaleString(getLanguage())}
      </summary>
      {open && <p className={styles.version}>{body}</p>}
    </details>
  );
}
/** Comparing long versions takes time: older ones wait until they are nearly on screen. */
function LazyDiff({
  eager,
  before,
  after,
}: {
  eager: boolean;
  before: string;
  after: string;
}) {
  const [near, setNear] = useState(eager);
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (near) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "600px" },
    );
    observer.observe(place.current!);
    return () => observer.disconnect();
  }, [near]);
  return near ? (
    <NoteDiff before={before} after={after} />
  ) : (
    <div ref={place} className={styles.pendingDiff} />
  );
}
function History({
  note,
  revisions,
  restoring,
  restore,
}: {
  note: Note;
  revisions: Revision[];
  restoring: boolean;
  restore: (revision: Revision, opener: HTMLElement) => Promise<void>;
}) {
  useLanguage();
  return (
    <>
      <p className="muted" role="status">
        {revisions.length
          ? t("reading.versions") + " · " + revisions.length
          : t("reading.empty")}
      </p>
      {revisions.map((revision, index) => (
        <div className="history-item" key={revision.version}>
          <div className="row">
            <span>
              {revision.version === note.version
                ? t("note.current_version")
                : t("note.version_value1", { value1: revision.version })}{" "}
              · {new Date(revision.changed_at).toLocaleString(getLanguage())}
              {revision.change_kind === "adopt" && (
                <> · {t("note.note_accepted")}</>
              )}
            </span>
            {revision.version !== note.version &&
              revision.body === note.body && (
                <span className="muted">{t("reading.same")}</span>
              )}
            {revision.version !== note.version &&
              revision.body !== note.body && (
                <button
                  className="button"
                  aria-disabled={restoring}
                  onClick={(event) =>
                    void restore(revision, event.currentTarget)
                  }
                >
                  {t("note.restore")}
                </button>
              )}
          </div>
          <RevisionText body={revision.body} />
          <LazyDiff
            eager={index < 3}
            before={revisions[index + 1]?.body ?? ""}
            after={revision.body}
          />
        </div>
      ))}
    </>
  );
}
function NoteEditor({ note }: { note: NoteDetail }) {
  useLanguage();
  const [options, setOptions] = useState(defaults);
  const trashed = note.trashed;
  const [editing, setEditing] = useState(
    () =>
      !trashed && (history.state as { edit?: boolean } | null)?.edit === true,
  );
  const page = useRef<HTMLDivElement>(null);
  const wasEditing = useRef(editing);
  useEffect(() => {
    // The editor held the focus and is gone: reading goes on at Edit.
    if (
      wasEditing.current &&
      !editing &&
      (!document.activeElement || document.activeElement === document.body)
    )
      page.current
        ?.querySelector<HTMLElement>("button[data-edit-note]")
        ?.focus({ preventScroll: true });
    wasEditing.current = editing;
  }, [editing]);
  const [caret, setCaret] = useState<number>();
  const manifest = usePlugins();
  const role = useWorkspaceRole();
  const online = useBrowserOnline();
  const [everSaved, setEverSaved] = useState(false);
  const [, navigate] = useLocation();
  const draft = useDraftEditor({
    note,
    draftKey: "note:" + note.id,
    enabled: !trashed,
  });
  const linkDraftBlocked =
    draft.dirty || !!draft.conflict || draft.state === "saving";
  const versionedAgentReview = manifest.data?.features?.includes(
    "agent_review_versioned",
  );
  const agentInbox = activePlugins(manifest.data?.plugins).find(
    (plugin) => plugin.id === "agent-inbox" && plugin.origin !== "operator",
  );
  const toolsAllowed =
    role === "owner" && !trashed && !editing && !linkDraftBlocked && online;
  const [reviewCopy, setReviewCopy] = useState<Note | null>(null);
  const reviewDraft = useRef(draft.body);
  reviewDraft.current = draft.body;
  const [reviewBase, setReviewBase] = useState<Note | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [compareAttempt, setCompareAttempt] = useState(0);
  const flag = useNoteFlag();
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const links = useNoteLinks(note);
  const historyRef = useRef<HTMLDetailsElement>(null);
  const article = useRef<HTMLDivElement>(null);
  const params = new URLSearchParams(useSearch());
  const paragraph = Number(params.get("paragraph"));
  const revision = Number(params.get("revision"));
  useEffect(() => {
    if (
      !Number.isSafeInteger(paragraph) ||
      paragraph < 1 ||
      revision !== note.version ||
      draft.dirty ||
      editing
    )
      return;
    const content = article.current?.querySelector<HTMLElement>(".note-body");
    const block =
      content &&
      relatedBlock(content, note.body, paragraph, history.state?.passageRange);
    if (block instanceof HTMLElement) {
      block.tabIndex = -1;
      block.focus({ preventScroll: true });
      block.scrollIntoView?.({ block: "center" });
    }
  }, [paragraph, revision, note.version, note.id, draft.dirty, editing]);
  const showHistory = params.get("history") === "1";
  const [historyOpen, setHistoryOpen] = useState(showHistory);
  const revisions = useHistory(note.id, historyOpen);
  // History is unmounted when collapsed. Keep the lock and dialog on the open note.
  const [restoring, setRestoring] = useState(false);
  async function restore(revision: Revision, opener: HTMLElement) {
    if (restoring) return;
    setRestoring(true);
    try {
      const current = await api.note(note.id);
      if (!opener.isConnected) return;
      if (
        !(await confirm({
          opener,
          title: t("note.restore_this_version"),
          body: (
            <>
              <p>
                {t("note.version_value1", {
                  value1: revision.version,
                })}{" "}
                · {new Date(revision.changed_at).toLocaleString(getLanguage())}
              </p>
              <p>{t("note.the_current_text_stays_in_history")}</p>
              <NoteDiff before={current.body} after={revision.body} />
            </>
          ),
          confirmLabel: t("note.restore"),
        }))
      )
        return;
      await api.restoreRevision(note.id, revision.version, current.version);
      await invalidateContent();
      toast.show({ message: t("note.version_restored") });
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.status === 409 || error.status === 412)
      ) {
        await invalidateContent();
        toast.show({ message: t("recovery.restore_changed") });
      } else toast.show({ message: failure(error) });
    } finally {
      setRestoring(false);
    }
  }
  const labelChanges = (note.suggestions ?? []).filter(
    (item) => item.action === "add_label" && item.receipt?.undoable,
  );
  const openHistory = () => {
    const details = historyRef.current;
    if (!details) return;
    details.open = true;
    setHistoryOpen(true);
    details.scrollIntoView?.({ block: "start" });
    details.querySelector("summary")?.focus();
  };
  useEffect(() => {
    if (showHistory) openHistory();
  }, [note.id, showHistory]);
  const name = note.title || t("vocabulary.untitled_note");
  useDocumentTitle(name);
  useEffect(() => {
    if (draft.state === "saving") setEverSaved(true);
  }, [draft.state]);
  useEffect(() => {
    setReviewCopy(null);
    if (!draft.conflict) {
      setReviewBase(null);
      return;
    }
    let cancelled = false;
    setCompareError(null);
    void api.note(note.id).then(
      (latest) => {
        if (!cancelled) setReviewBase(latest);
      },
      (error) => {
        if (!cancelled) setCompareError(failure(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [draft.conflict, note.id, compareAttempt]);
  const copyId =
    draft.conflict && draft.conflict !== note.id ? draft.conflict : null;
  const checkedReview = async () => {
    const [latest, copy] = await Promise.all([
      api.note(note.id),
      copyId ? api.note(copyId) : undefined,
    ]);
    if (
      !reviewBase ||
      latest.version !== reviewBase.version ||
      latest.body !== reviewBase.body ||
      reviewDraft.current !== draft.body ||
      (copy && copy.version !== (reviewCopy?.version ?? 1))
    ) {
      setReviewBase(latest);
      setReviewCopy(copy ?? null);
      throw new Error(
        t("sharednotes.the_saved_note_changed_again_review_its_latest"),
      );
    }
    return { latest: reviewBase, copy };
  };
  const trashCopy = async (id: string) => {
    // A generated copy starts at v1. Preserve it if someone has edited it.
    try {
      await api.flags(id, { trashed: true }, 1);
    } catch (error) {
      toast.show({
        message: failure(error),
        actionLabel: t("slots.open"),
        onAction: () => navigate("/n/" + id),
      });
    }
    await invalidateContent();
  };
  // Replacing keeps App's history depth marker (history.state) on the entry.
  const replace = (to: string) =>
    navigate(to, { replace: true, state: history.state });
  const leaveNote = () => (cameFromApp() ? history.back() : replace("/"));
  const status =
    draft.state === "saving"
      ? t("app.saving")
      : draft.state === "error" && draft.error
        ? draft.error.status === 0
          ? t("note.can_t_reach_the_server_your_changes_are")
          : draft.error.message
        : draft.conflict
          ? ""
          : draft.dirty
            ? t("note.unsaved_changes_on_this_device")
            : everSaved
              ? t("note.saved")
              : "";
  const menu = trashed
    ? [
        {
          label: t("note.restore"),
          onSelect: () => void flag(note, "trashed", false),
        },
        {
          label: t("note.delete_forever"),
          danger: true,
          onSelect: async () => {
            if (
              !(await confirm({
                title: t("note.delete_this_note_forever"),
                body: t("note.it_can_t_be_restored_afterwards"),
                confirmLabel: t("note.delete_forever"),
                danger: true,
              }))
            )
              return;
            try {
              await api.deleteNote(note.id);
              await invalidateContent();
              replace("/trash");
            } catch (error) {
              toast.show({ message: failure(error) });
            }
          },
        },
      ]
    : [
        {
          label: note.pinned ? t("note.unpin") : t("slots.pin"),
          onSelect: () => void flag(note, "pinned", !note.pinned),
        },
        {
          label: note.private
            ? t("note.let_ai_and_agents_read_it")
            : t("note.make_private"),
          hint: t("note.private_notes_stay_out_of_ai_and_agent"),
          onSelect: () =>
            void api
              .flags(note.id, { private: !note.private })
              .then(invalidateContent, (error) =>
                toast.show({ message: failure(error) }),
              ),
        },
        {
          label: note.archived ? t("note.unarchive") : t("app.archive"),
          onSelect: () =>
            void flag(note, "archived", !note.archived).then(
              (done) => done && !note.archived && leaveNote(),
            ),
        },
        {
          label: t("note.revision_history"),
          onSelect: openHistory,
        },
        {
          label: t("app.move_to_trash"),
          onSelect: () =>
            void flag(note, "trashed", true).then(
              (done) => done && leaveNote(),
            ),
        },
      ];
  return (
    <div
      ref={page}
      className="note-page"
      data-link-draft-blocked={linkDraftBlocked || undefined}
    >
      <header className="note-header">
        <div className="note-meta">
          <Back />
          <time dateTime={note.created_at}>
            {new Date(note.created_at).toLocaleString(getLanguage(), {
              dateStyle: "long",
              timeStyle: "short",
            })}
          </time>
          {note.private && (
            <span className="chip">
              <Icon name="lock" /> {t("note.private")}
            </span>
          )}
          <Provenance note={note} />
          <NoteAudience privateNote={note.private} />
        </div>
        <div className="row note-tools">
          <ShareNote id={note.id} title={note.title} />
          {!trashed && !editing && !draft.conflict && (
            <button
              className="button"
              data-edit-note
              onClick={() => {
                setCaret(undefined);
                setEditing(true);
              }}
            >
              <Icon name="edit" /> {t("note.edit")}
            </button>
          )}
          {role === "owner" && <NoteTools note={note} enabled={toolsAllowed} />}
          <MoreMenu label={t("note.more_actions")} items={menu} />
        </div>
      </header>
      {trashed && (
        <p className="notice">
          {t("note.in_trash")}{" "}
          <button
            className="link-button"
            onClick={() => void flag(note, "trashed", false)}
          >
            {t("note.restore")}
          </button>
        </p>
      )}
      {note.conflict_of && !trashed && (
        <CopyConflict note={note} original={note.conflict_of} />
      )}
      {draft.alternate && (
        <button
          className="button"
          type="button"
          disabled={draft.state === "saving"}
          onClick={draft.alternate}
        >
          {t("draft.alternate")}
        </button>
      )}
      {draft.conflict && reviewCopy && reviewCopy.version > 1 && (
        <section className="notice">
          <Link href={"/n/" + reviewCopy.id}>
            {t("sharednotes.open_preserved_edit")}
          </Link>
          <NoteDiff before={draft.body} after={reviewCopy.body} />
        </section>
      )}
      {draft.conflict && (
        <Conflict
          saved={reviewBase?.body ?? null}
          loadError={compareError}
          onRetry={() => setCompareAttempt((value) => value + 1)}
          mine={draft.body}
          mineName="yours"
          choices={[
            {
              label: t("note.keep_mine"),
              primary: true,
              run: async () => {
                const { latest, copy } = await checkedReview();
                if (!draft.resumeReviewed(latest))
                  throw new Error(t("note.keep_this_page_open_and_try_again"));
                if (!(await draft.save())) return;
                if (copy && copy.version === 1) await trashCopy(copy.id);
              },
            },
            {
              label: t("note.keep_saved"),
              run: async () => {
                const { latest, copy } = await checkedReview();
                if (!draft.discard(latest))
                  throw new Error(t("note.keep_this_page_open_and_try_again"));
                setEditing(false);
                if (copy && copy.version === 1) await trashCopy(copy.id);
              },
            },
            {
              label: t("review.keep_both"),
              run: async () => {
                const { latest, copy } = await checkedReview();
                let kept: string;
                if (
                  copyId &&
                  copy &&
                  (copy.version === 1 || copy.body === draft.body)
                ) {
                  if (copy.body !== draft.body) {
                    await api.updateNote(
                      copyId,
                      draft.body,
                      copy.version,
                      createIdempotencyKey(),
                    );
                  }
                  kept = copyId;
                } else
                  kept = (
                    await api.createNote(
                      draft.body,
                      createIdempotencyKey(),
                      undefined,
                      note.private,
                    )
                  ).id;
                draft.discard(latest);
                setEditing(false);
                await invalidateContent();
                toast.show({
                  message: t("note.your_version_is_a_separate_note"),
                  actionLabel: t("slots.open"),
                  onAction: () => navigate("/n/" + kept),
                });
              },
            },
          ]}
        />
      )}
      {editing || draft.conflict ? (
        <Editor
          note
          body={draft.body}
          setBody={draft.setBody}
          onSave={() => {
            if (!draft.dirty) return setEditing(false);
            void draft.save().then((saved) => {
              if (!saved) return;
              // At once: the reader shows the earlier text until the note is read again.
              void invalidateContent();
              setEditing(false);
            });
          }}
          upload={draft.uploadAttachment}
          busy={draft.state === "saving"}
          saveDisabled={!!draft.conflict}
          writingScope={
            !draft.conflict && !trashed && !note.private && !note.machine
              ? { key: note.id, noteId: note.id }
              : undefined
          }
          caret={caret}
          autoFocus
        />
      ) : (
        <Reader
          note={note}
          body={draft.body}
          options={options}
          setOptions={setOptions}
          openHistory={openHistory}
        >
          <div
            ref={article}
            className={trashed || options.mode ? undefined : "note-read"}
            onClick={(e) => {
              const target = e.target as HTMLElement;
              if (
                trashed ||
                options.mode ||
                target.closest("a,input,button,summary") ||
                window.getSelection()?.isCollapsed === false
              )
                return;
              setCaret(
                sourceOffset(e.currentTarget, e.clientX, e.clientY, draft.body),
              );
              setEditing(true);
            }}
          >
            <NoteBody
              note={note}
              links={links}
              body={
                draft.body.length === note.body.length ? draft.body : undefined
              }
              onCheckbox={
                trashed || options.mode
                  ? undefined
                  : (offset) => {
                      draft.setBody(toggleRenderedCheckbox(draft.body, offset));
                      // A second tick during the first save goes out right after it.
                      void draft.save().then(() => draft.save());
                    }
              }
            />
          </div>
        </Reader>
      )}
      <p
        className={"saved-line" + (draft.state === "error" ? " error" : "")}
        role="status"
      >
        {status}
      </p>
      {draft.storageFailed && (
        <p className="error" role="alert">
          {t("note.device_storage_is_full_or_unavailable_keep_this")}
        </p>
      )}
      <NoteAcceptance
        note={note}
        machine={
          role !== "viewer" &&
          note.machine &&
          manifest.data?.features?.includes("note_adoption") === true
        }
        agent={
          !!(
            versionedAgentReview &&
            role === "owner" &&
            agentInbox &&
            canRunOnNote(agentInbox, "mark-reviewed", note)
          )
        }
        blocked={trashed || editing || linkDraftBlocked}
        online={online}
      />
      {!trashed && !options.mode && <SuggestionLine note={note} />}
      <DecisionNoteActions note={note} editing={editing || linkDraftBlocked} />
      {note.private && (
        <p className="muted">
          {t("note.private_notes_stay_out_of_ai_and_agent")}
        </p>
      )}
      <LinkedNotes note={note} />
      <details
        className="history"
        ref={historyRef}
        onToggle={(event) => setHistoryOpen(event.currentTarget.open)}
      >
        <summary>
          {t("note.revision_history")}
          {labelChanges.length > 0 && !trashed && (
            <span className="history-unread">
              {t("note.label_undo_available")}
            </span>
          )}
        </summary>
        {historyOpen && (
          <>
            {!trashed && <AppliedLabelChanges items={labelChanges} />}
            {revisions.isPending && (
              <Loading query={revisions}>{t("note.loading_history")}</Loading>
            )}
            {revisions.error && (
              <LoadError
                error={revisions.error}
                busy={revisions.isFetching}
                retry={revisions.refetch}
              />
            )}
            {revisions.data && (
              <History
                note={note}
                revisions={revisions.data}
                restoring={restoring}
                restore={restore}
              />
            )}
          </>
        )}
      </details>
      <div className="note-panel">
        <NotePanel note={note} />
      </div>
      {dialog}
    </div>
  );
}
/** A conflicted copy holds an edit that could not join its original; compare and settle it here. */
function CopyConflict({ note, original }: { note: Note; original: string }) {
  useLanguage();
  const [, navigate] = useLocation();
  const toast = useToast();
  const [saved, setSaved] = useState<Note | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    void api.note(original).then(
      (value) => {
        if (!cancelled) setSaved(value);
      },
      (error) => {
        if (!cancelled) setLoadError(failure(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [original, attempt]);
  const reviewed = async () => {
    const [latest, copy] = await Promise.all([
      api.note(original),
      api.note(note.id),
    ]);
    if (
      !saved ||
      latest.version !== saved.version ||
      latest.body !== saved.body ||
      copy.version !== note.version ||
      copy.body !== note.body
    ) {
      setSaved(latest);
      await invalidateContent();
      throw new Error(
        t("sharednotes.the_saved_note_changed_again_review_its_latest"),
      );
    }
    return saved;
  };
  const settle = async (message: string) => {
    await api.flags(note.id, { trashed: true }, note.version);
    await invalidateContent();
    navigate("/n/" + original, { replace: true, state: history.state });
    toast.show({
      message,
      actionLabel: t("settingsplugins.undo"),
      onAction: () =>
        void api
          .flags(note.id, { trashed: false })
          .then(invalidateContent)
          .catch((error) => toast.show({ message: failure(error) })),
    });
  };
  return (
    <Conflict
      saved={saved?.body ?? null}
      loadError={loadError}
      onRetry={() => setAttempt((value) => value + 1)}
      mine={note.body}
      mineName="this copy"
      choices={[
        {
          label: t("note.keep_this_copy"),
          primary: true,
          run: async () => {
            const latest = await reviewed();
            await api.updateNote(
              original,
              note.body,
              latest.version,
              createIdempotencyKey(),
            );
            await settle(t("note.kept_this_copy_it_moved_into_the_original"));
          },
        },
        {
          label: t("note.keep_the_original"),
          run: async () => {
            await reviewed();
            await settle(t("note.copy_moved_to_trash"));
          },
        },
        {
          label: t("review.keep_both"),
          run: async () =>
            toast.show({
              message: t("note.both_notes_stay"),
              actionLabel: t("note.open_the_original"),
              onAction: () => navigate("/n/" + original),
            }),
        },
      ]}
    />
  );
}
function Viewer({ note }: { note: Note }) {
  const [options, setOptions] = useState(defaults);
  return (
    <Reader
      note={note}
      body={note.body}
      options={options}
      setOptions={setOptions}
    >
      <NoteBody note={note} />
    </Reader>
  );
}
export default function NotePage({ id }: { id: string }) {
  useLanguage();
  const role = useWorkspaceRole();
  const note = useNote(id);
  if (note.isPending)
    return <Loading query={note}>{t("note.opening_note")}</Loading>;
  if (note.error instanceof ApiError && note.error.status === 404)
    return <NotFound title={t("note.this_note_isn_t_here")} />;
  // A refresh that may work later leaves the open note; a refusal takes it away.
  const shown = !isUnavailable(note.error) && note.data;
  return (
    <>
      {note.error && (
        <LoadError
          error={note.error}
          busy={note.isFetching}
          retry={note.refetch}
        >
          {!shown && <Link href="/">{t("app.all_notes")}</Link>}
        </LoadError>
      )}
      {!shown ? null : role === "viewer" ? (
        <div className="note-page">
          <Back />
          <p className="muted">{t("collaboration.can_view")}</p>
          <Viewer key={id} note={shown} />
        </div>
      ) : (
        <NoteEditor key={id} note={shown} />
      )}
    </>
  );
}
