import { getLanguage, t, useLanguage } from "../lib/i18n";
import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useSearch as useLocationSearch } from "wouter";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  api,
  invalidateContent,
  useDraftEditor,
  useHosted,
  useOwner,
  type SharedNote,
} from "../lib";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { toggleRenderedCheckbox } from "../components/core/NoteCard";
import { NoteBody } from "../components/core/NoteCard";
import { useConfirm } from "../components/core/ConfirmDialog";
import { Loading, LoadError } from "../components/core/PageState";
import { isUnavailable } from "../lib/errors";

function sharedPath(id: string, workspaceId: string) {
  return `/shared/n/${encodeURIComponent(id)}?${new URLSearchParams({ workspace_id: workspaceId })}`;
}
function SharedEditor({
  note,
  show,
}: {
  note: SharedNote;
  show: (latest: SharedNote) => void;
}) {
  useLanguage();
  const update = useCallback(
    (id: string, body: string, version: number, key?: string) =>
      api.updateSharedNote(id, body, version, note.workspace_id, key),
    [note.workspace_id],
  );
  const draft = useDraftEditor({
    note,
    draftKey: "shared-note:" + note.workspace_id + ":" + note.id,
    update,
  });
  const [latest, setLatest] = useState<SharedNote | null>(null);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [confirm, dialog] = useConfirm();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(draft.dirty);
  useEffect(() => {
    if (!draft.conflict) {
      setLatest(null);
      return;
    }
    let cancelled = false;
    setLoadError(null);
    void api
      .sharedNote(note.id, note.workspace_id)
      .then((value) => {
        if (!cancelled) setLatest(value);
      })
      .catch((error: Error) => {
        if (!cancelled) setLoadError(error);
      });
    return () => {
      cancelled = true;
    };
  }, [draft.conflict, note.id, note.workspace_id, attempt]);
  /** Acts on the saved text only if it is still the one shown for review. */
  const settle = async (act: (saved: SharedNote) => unknown) => {
    setBusy(true);
    setError(null);
    try {
      const saved = await api.sharedNote(note.id, note.workspace_id);
      if (saved.version !== latest?.version) {
        setLatest(saved);
        setError(
          t("sharednotes.the_saved_note_changed_again_review_its_latest"),
        );
      } else await act(saved);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : t("sharednotes.could_not_save_your_review"),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {draft.alternate && (
        <button
          className="button"
          type="button"
          disabled={draft.state === "saving"}
          onClick={() => {
            setEditing(true);
            draft.alternate?.();
          }}
        >
          {t("draft.alternate")}
        </button>
      )}
      {editing || draft.conflict ? (
        <label className="stack">
          {t("sharednotes.note_text")}
          <textarea
            className="field"
            rows={16}
            value={draft.body}
            onChange={(event) => draft.setBody(event.target.value)}
          />
        </label>
      ) : (
        <NoteBody
          note={note}
          body={draft.body}
          onCheckbox={(offset) => {
            draft.setBody(toggleRenderedCheckbox(draft.body, offset));
            void draft.save();
          }}
        />
      )}
      {!editing && !draft.dirty && !draft.conflict && (
        <button className="button" onClick={() => setEditing(true)}>
          {t("note.edit")}
        </button>
      )}
      {draft.conflict && (
        <section
          className="card stack"
          aria-label={t("sharednotes.review_conflicting_edits")}
        >
          <h2>{t("sharednotes.review_conflicting_edits")}</h2>
          <p>
            {t("sharednotes.your_edit_was_preserved_review_the_latest_saved")}
          </p>
          <Link href={sharedPath(draft.conflict, note.workspace_id)}>
            {t("sharednotes.open_preserved_edit")}
          </Link>
          {latest && (
            <>
              <NoteBody note={latest} />
              <button
                className="button"
                disabled={busy}
                onClick={() =>
                  void settle(
                    (saved) => draft.resumeReviewed(saved) && draft.save(),
                  )
                }
              >
                {t("sharednotes.save_reviewed_text")}
              </button>
              <button
                className="button"
                disabled={busy}
                onClick={async (event) => {
                  if (
                    await confirm({
                      opener: event.currentTarget,
                      title: t("decisions.discard_edits"),
                      body: t("sharednotes.keep_saved_body"),
                      confirmLabel: t("note.keep_saved"),
                      danger: true,
                    })
                  )
                    void settle((saved) => {
                      if (!draft.discard(saved))
                        throw new Error(
                          t("note.keep_this_page_open_and_try_again"),
                        );
                      setEditing(false);
                      show(saved);
                    });
                }}
              >
                {t("note.keep_saved")}
              </button>
            </>
          )}
          {loadError && (
            <LoadError
              error={loadError}
              retry={() => setAttempt((value) => value + 1)}
            />
          )}
          {dialog}
        </section>
      )}
      {(editing || draft.dirty || draft.conflict) && (
        <button
          className="button primary"
          disabled={draft.state === "saving" || !!draft.conflict}
          onClick={() => {
            if (!draft.dirty) setEditing(false);
            else
              void draft.save().then((saved) => {
                if (!saved) return;
                // At once: the reader shows the earlier text until the note is read again.
                void invalidateContent();
                setEditing(false);
              });
          }}
        >
          {t("collaboration.done")}
        </button>
      )}
      <p role="status">
        {draft.state === "saving"
          ? t("app.saving")
          : draft.dirty
            ? t("note.unsaved_changes_on_this_device")
            : t("note.saved")}
      </p>
      {(draft.error || error) && (
        <p className="error" role="alert">
          {error ?? draft.error?.message}
        </p>
      )}
      {draft.storageFailed && (
        <p className="error" role="alert">
          {t("sharednotes.device_storage_is_unavailable_keep_this_tab_open")}
        </p>
      )}
    </>
  );
}
function SharedDetail({
  id,
  workspaceId,
}: {
  id: string;
  workspaceId?: string;
}) {
  useLanguage();
  const owner = useOwner();
  const client = useQueryClient();
  const queryKey = ["shared-note", workspaceId, id];
  const [, navigate] = useLocation();
  const [confirm, dialog] = useConfirm();
  const leave = useMutation({
    mutationFn: (source: string) => api.leaveSharedNote(id, source),
    onSuccess: () => {
      // Dropped rather than refreshed, so the list never shows the note again.
      client.removeQueries({ queryKey: ["shared-notes"] });
      navigate("/shared");
    },
  });
  const query = useQuery({
    queryKey,
    queryFn: () => api.sharedNote(id, workspaceId),
  });
  const shown = !isUnavailable(query.error) && query.data;
  useDocumentTitle(query.data?.title || t("sharednotes.shared_note"));
  return (
    <>
      <Link href="/shared">{t("sharednotes.shared_with_me")}</Link>
      {query.isPending && (
        <Loading query={query}>{t("note.opening_note")}</Loading>
      )}
      {query.error && (
        <LoadError
          error={query.error}
          busy={query.isFetching}
          retry={query.refetch}
        />
      )}
      {shown && (
        <>
          <h1 className="page-title">
            {shown.title || t("sharednotes.shared_note")}
          </h1>
          <p className="muted">
            {t("sharednotes.shared_by")}
            {shown.shared_by} ·{" "}
            {shown.share_role === "editor"
              ? t("collaboration.can_edit")
              : t("collaboration.can_view")}
          </p>
          {shown.share_role === "viewer" ? (
            <NoteBody note={shown} />
          ) : (
            <SharedEditor
              key={owner + ":" + shown.workspace_id + ":" + id}
              note={shown}
              show={(latest) => client.setQueryData(queryKey, latest)}
            />
          )}
          <button
            className="button"
            disabled={leave.isPending}
            onClick={async (event) => {
              if (
                await confirm({
                  opener: event.currentTarget,
                  title: t("sharednotes.remove_from_my_notes"),
                  body: t("sharednotes.remove_from_my_notes_body", {
                    person: shown.shared_by,
                  }),
                  confirmLabel: t("sharednotes.remove_from_my_notes"),
                  danger: true,
                })
              )
                leave.mutate(shown.workspace_id);
            }}
          >
            {t("sharednotes.remove_from_my_notes")}
          </button>
          {leave.error && (
            <p className="error" role="alert">
              {leave.error.message}
            </p>
          )}
          {dialog}
        </>
      )}
    </>
  );
}
export default function SharedNotesPage({ id }: { id?: string }) {
  useLanguage();
  const search = useLocationSearch();
  const workspaceId =
    new URLSearchParams(search).get("workspace_id") ?? undefined;
  return id ? (
    <SharedDetail id={id} workspaceId={workspaceId} />
  ) : (
    <SharedList />
  );
}
function SharedList() {
  useLanguage();
  const hosted = useHosted();
  const query = useInfiniteQuery({
    queryKey: ["shared-notes"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.sharedNotes(pageParam),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    enabled: hosted,
  });
  const notes =
    (!isUnavailable(query.error) &&
      query.data?.pages.flatMap((page) => page.notes)) ||
    [];
  useDocumentTitle(t("app.shared_with_me"));
  return (
    <>
      <h1 className="page-title">{t("app.shared_with_me")}</h1>
      {query.error && (
        <LoadError
          error={query.error}
          busy={query.isFetching}
          retry={
            query.isFetchNextPageError ? query.fetchNextPage : query.refetch
          }
        />
      )}
      {!hosted ? (
        <p className="muted">
          {t("sharednotes.this_spunto_has_one_owner_so_there_is")}
        </p>
      ) : query.isPending ? (
        <Loading query={query}>{t("sharednotes.opening_shared_notes")}</Loading>
      ) : !notes.length ? (
        !query.error && (
          <p className="muted">
            {t("sharednotes.notes_shared_with_your_account_will_appear_here")}
          </p>
        )
      ) : (
        notes.map((note) => (
          <article className="entry" key={note.workspace_id + ":" + note.id}>
            <Link href={sharedPath(note.id, note.workspace_id)}>
              {note.title || t("sharednotes.shared_note")}
            </Link>
            <p className="muted">
              {t("sharednotes.shared_by")}
              {note.shared_by} ·{" "}
              {note.share_role === "editor"
                ? t("collaboration.can_edit")
                : t("collaboration.can_view")}
            </p>
            <time dateTime={note.updated_at}>
              {new Date(note.updated_at).toLocaleDateString(getLanguage())}
            </time>
          </article>
        ))
      )}
      {!!notes.length && query.hasNextPage && (
        <button
          className="button"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t("search.load_more_results")}
        </button>
      )}
    </>
  );
}
