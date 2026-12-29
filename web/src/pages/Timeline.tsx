import { labelKey, appendLabel } from "../lib/text";
import { t, useLanguage } from "../lib/i18n";
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "wouter";
import {
  api,
  invalidateContent,
  useNotes,
  useDraftEditor,
  useDeleteLabel,
  useManifest,
  useLabels,
  labelTokens,
  useSyncState,
  useWorkspaceRole,
} from "../lib";
import type { LabelImpact } from "../lib/labelImpact";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { supportsDecisionCapture } from "../features/decisionJournalData";
import {
  activePlugins,
  ReviewLine,
  DailySlip,
} from "../features/TimelineSlots";
import { Editor } from "../components/core/Editor";
import { Icon } from "../components/core/Icon";
import { MoreMenu } from "../components/core/Menu";
import { NotFound } from "../components/core/NotFound";
import { Loading } from "../components/core/PageState";
import { useConfirm } from "../components/core/ConfirmDialog";
import { useToast } from "../components/core/Toast";
import { TimelinePages } from "../components/core/TimelinePages";

const DecisionCapture = lazy(() =>
  import("../features/DecisionJournal").then((module) => ({
    default: module.DecisionCapture,
  })),
);

const LabelDialog = lazy(() => import("../features/LabelDialog"));

const notesCount = (count: number) => t("count.note", { count });
function LabelMenu({
  disabled,
  onChoose,
}: {
  disabled: boolean;
  onChoose: (action: "rename" | "merge" | "remove") => void;
}) {
  useLanguage();
  return (
    <MoreMenu
      label={t("timeline.label_actions")}
      disabled={disabled}
      items={[
        { label: t("timeline.rename"), onSelect: () => onChoose("rename") },
        { label: t("timeline.merge_into"), onSelect: () => onChoose("merge") },
        {
          label: t("timeline.remove_label"),
          onSelect: () => onChoose("remove"),
          danger: true,
        },
      ]}
    />
  );
}

// Set when a rename or merge lands on the new label, so focus returns to its title.
let focusLabelTitle = false;
function Empty({
  heading: Heading,
  title,
  children,
}: {
  heading: "h1" | "h2";
  title: string;
  children?: ReactNode;
}) {
  useLanguage();
  return (
    <div className="empty">
      <Heading>{title}</Heading>
      {children}
    </div>
  );
}

export default function Timeline({
  view = "timeline",
  label,
}: {
  view?: string;
  label?: string;
}) {
  const language = useLanguage();
  const role = useWorkspaceRole();
  const canEdit = role !== "viewer";
  const [, navigate] = useLocation();
  const toast = useToast();
  const [confirm, confirmDialog] = useConfirm();
  const manifest = useManifest();
  const plugins = activePlugins(manifest.data?.plugins);
  const pluginView = view.includes("/")
    ? plugins
        .find((plugin) => plugin.id === view.split("/")[0])
        ?.contributes?.views?.find((item) => item.id === view.split("/")[1])
    : undefined;
  const journal = plugins.find((plugin) => plugin.id === "decision-journal");
  const decisionCapture = role === "owner" && supportsDecisionCapture(journal);
  const decisionsView = view === "decision-journal/journal";
  const notes = useNotes({ view, label, limit: 50 });
  const draft = useDraftEditor({
    draftKey: label ? "composer:" + label : "composer",
    enabled: canEdit,
  });
  const [draftEpoch, setDraftEpoch] = useState(0);
  const { online } = useSyncState();
  const [addLabel, setAddLabel] = useState(true);
  const labels = useLabels();
  const remove = useDeleteLabel();
  const [action, setAction] = useState<"rename" | "merge" | null>(null);
  const [emptying, setEmptying] = useState<"counting" | "deleting">();
  const [emptyError, setEmptyError] = useState<string | null>(null);
  const reviewDate = useRef<HTMLInputElement>(null);
  const all = useMemo(
    () => notes.data?.pages.flatMap((p) => p.notes) ?? [],
    [notes.data],
  );
  const count = useMemo(() => {
    if (!label) return;
    const key = labelKey(label);
    return labels.data?.labels.find((l) => labelKey(l.path) === key)?.count;
  }, [label, labels.data]);
  const title = label
    ? "#" + label
    : view === "archive"
      ? t("app.archive")
      : view === "trash"
        ? t("app.trash")
        : view === "active-pinned"
          ? t("library.pinned")
          : view === "active-unlabeled"
            ? t("library.unlabeled")
            : pluginView?.title;
  useDocumentTitle(title);
  const EmptyHeading = label || view !== "timeline" ? "h2" : "h1";
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!focusLabelTitle) return;
    focusLabelTitle = false;
    heading.current?.focus();
  }, []);
  async function save() {
    if (
      draft.decision &&
      (!decisionCapture || reviewDate.current?.reportValidity() === false)
    )
      return;
    // The view's label is added once, on save, unless the owner removed the chip.
    if (
      label &&
      addLabel &&
      draft.body.trim() &&
      !labelTokens(draft.body).some((token) => token.key === labelKey(label))
    )
      draft.setBody(appendLabel(draft.body, label));
    setDraftEpoch((draft) => draft + 1);
    setAddLabel(true);
    const saving = draft.save();
    // Not after the request: by then the writer may be somewhere else.
    document.getElementById("composer")?.focus();
    await saving;
  }
  async function removeLabel() {
    if (!label) return;
    const preview = await Promise.all([
      import("../components/core/NoteDiff"),
      api.request<LabelImpact>("/api/v1/labels/impact", {
        method: "POST",
        body: { old: label, new: null },
      }),
    ]).catch(() => null);
    if (!preview) {
      toast.show({ message: t("labels.preview_failed") });
      return;
    }
    const [{ NoteDiff }, impact] = preview;
    const ok = await confirm({
      title: t("timeline.remove_value1", { value1: label }),
      body: (
        <>
          <p>
            {(impact
              ? t("timeline.takes_value1_out_of_value2", {
                  value1: label,
                  value2: notesCount(impact.notes),
                })
              : "") +
              t("timeline.the_note_text_stays_child_labels_are_removed")}
          </p>
          {impact.descendants?.length ? (
            <p>
              {t("labels.descendants", {
                labels: impact.descendants.map((item) => "#" + item).join(", "),
              })}
            </p>
          ) : null}
          {impact.samples?.map((sample) => (
            <NoteDiff
              key={sample.id}
              before={sample.before}
              after={sample.after}
            />
          ))}
        </>
      ),
      confirmLabel: t("timeline.remove_label"),
      danger: true,
    });
    if (!ok) return;
    let result;
    try {
      result = await remove.mutateAsync({
        path: label,
        revision: impact.revision,
      });
    } catch (error) {
      toast.show({
        message:
          error instanceof Error ? error.message : t("labels.preview_failed"),
      });
      return;
    }
    navigate("/");
    toast.show({
      message: t("timeline.removed_from_value1", {
        value1: notesCount(result.rewritten),
      }),
    });
  }
  async function emptyTrash() {
    setEmptying("counting");
    setEmptyError(null);
    try {
      const preview = await api.trashPreview();
      setEmptying(undefined);
      if (
        await confirm({
          title: t("timeline.delete_value1_forever", {
            value1: notesCount(preview.count),
          }),
          body: t("timeline.this_can_t_be_undone"),
          confirmLabel: t("note.delete_forever"),
          danger: true,
        })
      ) {
        setEmptying("deleting");
        const { deleted } = await api.emptyTrash(preview.revision);
        toast.show({
          message: t("timeline.deleted_value1_forever", {
            value1: notesCount(deleted),
          }),
        });
        await invalidateContent();
      }
    } catch (error) {
      setEmptyError(
        error instanceof Error &&
          "code" in error &&
          error.code === "trash_changed"
          ? t("recovery.trash_changed")
          : error instanceof Error
            ? error.message
            : t("timeline.could_not_empty_trash_try_again"),
      );
    } finally {
      setEmptying(undefined);
    }
  }
  if (view.includes("/") && manifest.data && !pluginView)
    return <NotFound title={t("timeline.this_view_isn_t_here")} />;
  const suggested = plugins.some((plugin) => plugin.id === "label-suggestions");
  return (
    <>
      {label ? (
        <div className="label-title">
          <h1 ref={heading} className="page-title" tabIndex={-1}>
            #{label} <span className="muted">{count ?? all.length}</span>
          </h1>
          {canEdit && (
            <LabelMenu
              disabled={remove.isPending}
              onChoose={(choice) =>
                choice === "remove"
                  ? void removeLabel().catch((error: Error) =>
                      toast.show({ message: error.message }),
                    )
                  : setAction(choice)
              }
            />
          )}
        </div>
      ) : (
        title && <h1 className="page-title">{title}</h1>
      )}
      {action && label && (
        <Suspense fallback={null}>
          <LabelDialog
            label={label}
            merge={action === "merge"}
            onClose={() => setAction(null)}
            onRename={() => {
              focusLabelTitle = true;
            }}
          />
        </Suspense>
      )}
      {confirmDialog}
      {decisionsView && journal && (
        <div className="decision-capture">
          <p className="muted">{t("decisions.view_description")}</p>
          <Suspense fallback={null}>
            <DecisionCapture plugin={journal} />
          </Suspense>
        </div>
      )}
      {view === "timeline" && canEdit && (
        <>
          {label && addLabel && (
            <p className="composer-label">
              <span className="chip">
                <span>#{label}</span>
                <button
                  aria-label={t("timeline.don_t_add_value1_to_this_note", {
                    value1: label,
                  })}
                  onClick={() => {
                    setAddLabel(false);
                    document.getElementById("composer")?.focus();
                  }}
                >
                  <Icon name="close" />
                </button>
              </span>
              <span className="muted">{t("timeline.added_when_you_save")}</span>
            </p>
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
          <Editor
            body={draft.body}
            setBody={draft.setBody}
            onSave={() => void save()}
            upload={draft.uploadAttachment}
            autoFocus={false}
            compact
            draftEpoch={draftEpoch}
            privateCapture={draft.private}
            writingScope={
              draft.decision || draft.private
                ? undefined
                : { key: JSON.stringify([label, draftEpoch]) }
            }
            saveDisabled={!!draft.decision && !decisionCapture}
            onRecordDecision={
              decisionCapture
                ? () => draft.setDecision(draft.decision ?? {})
                : undefined
            }
            capturePrivacy={
              <>
                <label
                  className="capture-private"
                  title={t("audience.private")}
                >
                  <input
                    type="checkbox"
                    checked={draft.private}
                    onChange={(event) => draft.setPrivate(event.target.checked)}
                    aria-describedby="capture-private-help"
                  />{" "}
                  {t("note.private")}
                </label>
                <span id="capture-private-help" className="sr-only">
                  {t("audience.private")} {t("audience.shared")}
                </span>
              </>
            }
            captureOptions={
              <>
                {(decisionCapture || draft.decision) && (
                  <div className="composer-decision">
                    <label className="decision-toggle">
                      <input
                        type="checkbox"
                        checked={!!draft.decision}
                        onChange={(event) =>
                          draft.setDecision(
                            event.target.checked ? {} : undefined,
                          )
                        }
                      />{" "}
                      {t("decisions.composer_type")}
                    </label>
                    {draft.decision && (
                      <>
                        {!decisionCapture && (
                          <p role="status">
                            {t("decisions.composer_unavailable")}
                          </p>
                        )}
                        <label className="stack">
                          {t("decisions.form.rationale")}
                          <textarea
                            className="field"
                            rows={2}
                            maxLength={700}
                            value={draft.decision.rationale ?? ""}
                            onChange={(event) =>
                              draft.setDecision({
                                ...draft.decision,
                                rationale: event.target.value,
                              })
                            }
                          />
                        </label>
                        <label className="stack">
                          {t("decisions.form.review_on")}
                          <input
                            className="field"
                            ref={reviewDate}
                            type="date"
                            min="0001-01-01"
                            max="9999-12-31"
                            value={draft.decision.review_on ?? ""}
                            onChange={(event) =>
                              draft.setDecision({
                                ...draft.decision,
                                review_on: event.target.value,
                              })
                            }
                          />
                        </label>
                      </>
                    )}
                  </div>
                )}
              </>
            }
            // Offline, the banner above already says the server can't be reached.
            error={
              online || draft.error?.status !== 0
                ? draft.error?.message
                : undefined
            }
            busy={draft.state === "saving"}
          />
          {draft.storageFailed && (
            <p className="error" role="alert">
              {t("note.device_storage_is_full_or_unavailable_keep_this")}
            </p>
          )}
          {draft.hasNextDraft && (
            <button
              className="button"
              onClick={() => {
                setDraftEpoch((draft) => draft + 1);
                draft.switchDraft();
              }}
            >
              {t("decisions.switch_draft")}
            </button>
          )}
          {!label && journal && !decisionCapture && (
            <div className="decision-capture">
              <Suspense fallback={null}>
                <DecisionCapture plugin={journal} />
              </Suspense>
            </div>
          )}
          <ReviewLine />
          <DailySlip />
        </>
      )}
      {view === "trash" && all.length > 0 && (
        <p className="muted">
          {t("timeline.notes_here_are_deleted_for_good_after_30")}{" "}
          {canEdit && (
            <button
              className="button danger"
              disabled={!!emptying}
              onClick={() => void emptyTrash()}
            >
              {emptying === "counting"
                ? t("timeline.counting_notes")
                : emptying
                  ? t("timeline.deleting_notes")
                  : t("timeline.empty_trash")}
            </button>
          )}
        </p>
      )}
      {emptyError && (
        <p className="error" role="alert">
          {emptyError}
        </p>
      )}
      {notes.isPending && (
        <Loading query={notes}>{t("timeline.loading_notes")}</Loading>
      )}
      {notes.isError && (
        <p className="error" role="alert">
          {notes.error.message}{" "}
          <button
            className="button"
            onClick={() =>
              void (notes.isFetchNextPageError
                ? notes.fetchNextPage()
                : notes.refetch())
            }
          >
            {t("app.try_again")}
          </button>
        </p>
      )}
      {!notes.isPending &&
        !all.length &&
        !notes.isError &&
        (label ? (
          <Empty
            heading={EmptyHeading}
            title={t("timeline.nothing_under_value1_yet", { value1: label })}
          >
            {canEdit && <p>{t("timeline.automatic_label", { label })}</p>}
          </Empty>
        ) : decisionsView ? (
          <Empty heading={EmptyHeading} title={t("decisions.empty")} />
        ) : view === "archive" ? (
          <Empty heading={EmptyHeading} title={t("timeline.nothing_archived")}>
            <p>{t("timeline.archive_keeps_a_note_out_of_the_timeline")}</p>
          </Empty>
        ) : view === "trash" ? (
          <Empty heading={EmptyHeading} title={t("timeline.trash_is_empty")}>
            <p>{t("timeline.deleted_notes_stay_here_for_30_days")}</p>
          </Empty>
        ) : view === "timeline" && canEdit ? (
          <Empty
            heading={EmptyHeading}
            title={t("timeline.a_quiet_place_for_loose_ideas")}
          >
            <p>
              {t(
                suggested
                  ? "timeline.empty_help_suggestions"
                  : "timeline.empty_help",
              )}
            </p>
          </Empty>
        ) : (
          <Empty
            heading={EmptyHeading}
            title={t("timeline.no_notes_here_yet")}
          />
        ))}
      {all.length > 0 && (
        <TimelinePages
          key={view + ":" + label}
          notes={all}
          tasks={view === "tasks/tasks"}
          hasNext={notes.hasNextPage}
          loading={notes.isFetchingNextPage}
          failed={notes.isFetchNextPageError}
          fetchNext={notes.fetchNextPage}
        />
      )}
    </>
  );
}
