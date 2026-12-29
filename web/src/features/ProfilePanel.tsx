import { RecoveryChecklist } from "./RecoveryChecklist";
import { t, useLanguage } from "../lib/i18n";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { api } from "../lib/api";
import {
  currentOwner,
  useAuth,
  useHosted,
  useWorkspaceRole,
} from "../lib/query";
import { ApiError } from "../lib/errors";
import { useToast } from "../components/core/Toast";
import {
  DraftController,
  draftStorageKey,
  loadDraft,
  signOutCount,
  keptDrafts,
  copyDraftText,
} from "../lib/drafts";
import type { Session } from "../lib/types";
import { Dialog } from "./Dialog";
import { copyText } from "./copy";
import { plural } from "./format";
import { AccountIdentityDetails } from "./AccountIdentity";
import styles from "./Feature.module.css";

export function ProfilePanel({
  onShowGuide,
}: {
  onShowGuide?: (trigger: HTMLElement) => void;
}) {
  useLanguage();
  const hosted = useHosted();
  const role = useWorkspaceRole();
  return (
    <>
      <h1>{t("profilepanel.profile")}</h1>
      {new URLSearchParams(window.location.search).has("recover_access") && (
        <RecoveryChecklist />
      )}
      {hosted ? (
        <>
          <p className="muted">
            {role === "owner" && t("profilepanel.account_explanation") + " "}
            <Link href="/settings/account">
              {t("profilepanel.account_settings")}
            </Link>
            .
          </p>
          {role === "owner" && <DisplayName />}
        </>
      ) : (
        <>
          <AccountIdentityDetails />
          <Password />
        </>
      )}
      {onShowGuide && (
        <>
          <h2>{t("profilepanel.guide")}</h2>
          <p className="muted">
            {t("profilepanel.the_four_first_run_steps_writing_labels_search")}
          </p>
          <button onClick={(event) => onShowGuide(event.currentTarget)}>
            {t("profilepanel.show_guide")}
          </button>
        </>
      )}
      <SignOut />
    </>
  );
}

/** Hosted spaces keep the optional display name; a single-owner install has no use for it. */
function DisplayName() {
  useLanguage();
  const query = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const client = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const saved = query.data?.owner_display_name ?? "";
  const name = draft ?? saved;
  const save = useMutation({
    mutationFn: async () => {
      const owner = currentOwner();
      const session = client.getQueryData<Session>(["session"])?.credential_id;
      const data = await api.saveSettings({ owner_display_name: name.trim() });
      return { data, owner, session };
    },
    onSuccess: ({ data, owner, session }) => {
      if (
        !owner ||
        owner !== currentOwner() ||
        session !== client.getQueryData<Session>(["session"])?.credential_id
      )
        return;
      client.setQueryData(["settings"], data);
      setDraft(null);
    },
  });
  const error = save.error ?? query.error;
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <div className={styles.formField}>
          <label htmlFor="owner-display-name">
            {t("profilepanel.display_name_optional")}
          </label>
          <input
            className="field"
            id="owner-display-name"
            value={name}
            maxLength={80}
            autoComplete="off"
            disabled={!query.data || save.isPending}
            onChange={(event) => {
              setDraft(event.target.value);
              save.reset();
            }}
            aria-describedby="display-name-help"
          />
          <small id="display-name-help">
            {t("profilepanel.up_to_80_characters_leave_blank_to_clear")}
          </small>
        </div>
        <button
          className="primary"
          disabled={!query.data || save.isPending || name.trim() === saved}
        >
          {save.isPending ? t("app.saving") : t("profilepanel.save_profile")}
        </button>
      </form>
      {query.isPending && (
        <p role="status">{t("profilepanel.loading_profile")}</p>
      )}
      {save.isSuccess && <p role="status">{t("profilepanel.profile_saved")}</p>}
      {error && (
        <p className="error" role="alert">
          {error.message}
        </p>
      )}
    </>
  );
}

function Password() {
  useLanguage();
  const query = useQuery({
    queryKey: ["session"],
    queryFn: () => api.session(),
  });
  const [password, setPassword] = useState("");
  const [repeated, setRepeated] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const [revealed, reveal] = useState(false);
  const repeatedField = useRef<HTMLInputElement>(null);
  const [confirm, setConfirm] = useState(false);
  const change = useMutation({
    mutationFn: () => api.changePassword(password),
    onSuccess: () => {
      setPassword("");
      setRepeated("");
      location.assign("/settings/profile?recover_access=1");
    },
  });
  return (
    <>
      <h2>{t("profilepanel.password")}</h2>
      {query.data?.password_managed ? (
        <p className={styles.secret}>{t("profilepanel.managed_password")}</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const differs = password !== repeated;
            setMismatch(differs);
            if (differs) repeatedField.current?.focus();
            else setConfirm(true);
          }}
        >
          <label className={styles.formField}>
            {t("accountpanel.new_password")}
            <input
              className="field"
              type={revealed ? "text" : "password"}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={password}
              autoComplete="new-password"
              minLength={12}
              maxLength={1024}
              required
              onChange={(e) => {
                setPassword(e.target.value);
                setMismatch(false);
              }}
            />
            <small>
              {t("profilepanel.at_least_12_characters_changing_it_signs_out")}
            </small>
          </label>
          <label className={styles.formField}>
            {t("accountpanel.confirm_new_password")}
            <input
              className="field"
              ref={repeatedField}
              type={revealed ? "text" : "password"}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={repeated}
              autoComplete="new-password"
              maxLength={1024}
              required
              aria-invalid={mismatch || undefined}
              aria-describedby={mismatch ? "password-mismatch" : undefined}
              onChange={(e) => {
                setRepeated(e.target.value);
                setMismatch(false);
              }}
            />
          </label>
          {mismatch && (
            <p className="error" role="alert" id="password-mismatch">
              {t("accountpanel.the_passwords_do_not_match")}
            </p>
          )}
          <div className={styles.row}>
            <button type="button" onClick={() => reveal(!revealed)}>
              {revealed ? t("journey.hide") : t("journey.show")}
            </button>
            <button disabled={!password}>
              {t("profilepanel.change_password")}
            </button>
          </div>
        </form>
      )}
      {!confirm && change.error && (
        <p className="error" role="alert">
          {change.error.message}
        </p>
      )}
      {confirm && (
        <Dialog
          title={t("profilepanel.change_your_password")}
          onClose={() => setConfirm(false)}
          footer={
            <>
              <button onClick={() => setConfirm(false)}>
                {t("profilepanel.cancel")}
              </button>
              <button
                className="primary"
                disabled={change.isPending}
                onClick={() => change.mutate()}
              >
                {t("profilepanel.change_password_2")}
              </button>
            </>
          }
        >
          <p>{t("profilepanel.your_web_sessions_will_be_signed_out_device")}</p>
          {change.error && (
            <p className="error" role="alert">
              {change.error.message}
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}

/** Notes kept only on this browser, drafts and captures waiting to sync; signing out erases them. */
function unsentNotes() {
  const owner = currentOwner();
  try {
    return owner ? signOutCount(localStorage, owner) : 0;
  } catch {
    /* Unreadable storage holds nothing to warn about. */
    return 0;
  }
}

function SignOut() {
  useLanguage();
  const auth = useAuth();
  const toast = useToast();
  const [, navigate] = useLocation();
  const [prompt, show] = useState<{
    owner: string;
    opener: HTMLElement;
    review?: boolean;
  }>();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const owner = currentOwner();
  // This browser forgets the session either way; only the server can end it.
  const warnUnconfirmed = (error: unknown) => {
    if (error instanceof ApiError && error.status === 401) return;
    toast.show({
      message: t("profilepanel.sign_out_unconfirmed"),
      actionLabel: t("app.try_again"),
      timeoutMs: 60_000,
      onAction: async () => {
        // Someone has signed in again since: that session is not the one to end.
        if (currentOwner()) return;
        try {
          await api.logout();
          toast.show({ message: t("profilepanel.signed_out") });
        } catch (error) {
          warnUnconfirmed(error);
        }
      },
    });
  };
  const signOut = async () => {
    if (prompt && prompt.owner !== currentOwner()) return;
    show(undefined);
    setPending(true);
    try {
      await auth.logout();
      navigate("/", { replace: true });
    } catch (error) {
      setPending(false);
      warnUnconfirmed(error);
    }
  };
  const unsent = prompt ? unsentNotes() : 0;
  const rows = [];
  if (prompt?.review && prompt.owner === owner) {
    const prefix = draftStorageKey(owner, "");
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const d = loadDraft(localStorage, key);
      if (!d) continue;
      const text = copyDraftText(d);
      if (!text && !d.pending) continue;
      const retry = async () => {
        if (
          owner !== currentOwner() ||
          JSON.stringify(loadDraft(localStorage, key)) !== JSON.stringify(d)
        )
          return;
        let name: string;
        try {
          name = decodeURIComponent(key.slice(prefix.length).split(":")[0]);
        } catch {
          return;
        }
        const workspace = name.startsWith("shared-note:")
          ? name.split(":")[1]
          : undefined;
        const controller = new DraftController(
          localStorage,
          key,
          {
            create: api.createNote,
            update: workspace
              ? (id, body, v, k) =>
                  api.updateSharedNote(id, body, v, workspace, k)
              : api.updateNote,
          },
          d.noteId && !name.startsWith("composer")
            ? { id: d.noteId, body: d.body, version: d.version ?? 1 }
            : undefined,
        );
        setPending(true);
        setNotice("");
        try {
          do {
            await controller.saveAutomatically();
          } while (
            (controller.waiting().length ||
              (!!d.noteId && controller.getSnapshot().dirty)) &&
            controller.canSaveAutomatically() &&
            !controller.getSnapshot().error &&
            currentOwner() === owner
          );
          setNotice(controller.getSnapshot().error?.message ?? "");
        } finally {
          setPending(false);
        }
      };
      rows.push(
        <article key={key} className="card stack">
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {text}
          </pre>
          <div className="row">
            <button
              onClick={() =>
                void copyText(text).then((ok) =>
                  setNotice(t(ok ? "settingsaccess.copied" : "app.try_again")),
                )
              }
            >
              {t("draft.copy")}
            </button>
            {(d.pending ||
              !!d.outbox?.length ||
              (!!d.noteId && !d.conflict && !d.retryBlocked)) && (
              <button disabled={pending} onClick={() => void retry()}>
                {t("app.try_again")}
              </button>
            )}
          </div>
        </article>,
      );
    }
  }
  return (
    <>
      <h2>{t("profilepanel.sign_out_2")}</h2>
      <p className="muted">
        {t("profilepanel.signs_this_browser_out_other_devices_stay_signed")}
      </p>
      <button
        disabled={pending}
        onClick={(e) =>
          owner && unsentNotes()
            ? show({ owner, opener: e.currentTarget })
            : void signOut()
        }
      >
        {pending ? t("profilepanel.signing_out") : t("profilepanel.sign_out_2")}
      </button>
      {prompt && prompt.owner === owner && (
        <Dialog
          title={t(prompt.review ? "draft.review" : "profilepanel.sign_out")}
          opener={prompt.opener}
          onClose={() => show(undefined)}
          footer={
            <>
              <button onClick={() => show(undefined)}>
                {t("profilepanel.cancel")}
              </button>
              {prompt.review ? (
                <button
                  disabled={pending}
                  onClick={() => show({ ...prompt, review: false })}
                >
                  {t("slots.back")}
                </button>
              ) : (
                <>
                  {!!unsent && (
                    <button
                      onClick={() => {
                        setNotice("");
                        show({ ...prompt, review: true });
                      }}
                    >
                      {t("draft.review")}
                    </button>
                  )}
                  <button className="danger" onClick={() => void signOut()}>
                    {t(
                      unsent
                        ? "profilepanel.sign_out_and_erase"
                        : "profilepanel.sign_out_2",
                    )}
                  </button>
                </>
              )}
            </>
          }
        >
          {prompt.review ? (
            <>
              {unsent > keptDrafts(localStorage, owner).unsent && (
                <p>{t("profilepanel.other_spaces")}</p>
              )}
              {rows}
              {notice && <p role="status">{notice}</p>}
            </>
          ) : (
            !!unsent && (
              <p>
                {t("profilepanel.value1_on_this_browser_will_be_erased", {
                  value1: plural(unsent, "unsent_note"),
                })}
              </p>
            )
          )}
        </Dialog>
      )}
    </>
  );
}
