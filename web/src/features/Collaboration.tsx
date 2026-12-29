import { getLanguage, t, useLanguage } from "../lib/i18n";
import { useId, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import {
  api,
  currentSession,
  switchWorkspace,
  useHosted,
  useOwner,
  useWorkspaceRole,
  type AccessGrant,
  type Workspace,
} from "../lib";
import { useConfirm } from "../components/core/ConfirmDialog";
import { useRemovalFocus } from "./focus";
import { choiceLabel, localMinute } from "./format";
import { OutgoingShares } from "./OutgoingShares";
import { NoteAudience } from "./NoteAudience";
import { FollowSpace } from "./Notifications";
import { Dialog } from "./Dialog";
import { ErrorLine, lastError } from "./SettingsParts";
import styles from "./Feature.module.css";

type GrantRole = Exclude<AccessGrant["role"], "owner">;

function RoleOptions() {
  useLanguage();
  return (
    <>
      <option value="viewer">{t("collaboration.can_view")}</option>
      <option value="editor">{t("collaboration.can_edit")}</option>
    </>
  );
}

function GrantForm({
  add,
  disabled,
  pending,
  space,
}: {
  space?: string;
  add: (
    account: string,
    role: GrantRole,
    expires_at?: string | null,
  ) => Promise<unknown>;
  disabled: boolean;
  pending: boolean;
}) {
  useLanguage();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<GrantRole>("viewer");
  const revision = useRef(0);
  const [success, setSuccess] = useState<{
    account: string;
    role: GrantRole;
  }>();
  const [expires, setExpires] = useState("");
  const expiryError = useId();
  const expiry = expires ? new Date(expires).getTime() : null;
  const past = expiry !== null && !(expiry > Date.now());
  const account = email.trim();
  const ready = !disabled && !pending && !!account && !past;
  return (
    <form
      className={`${styles.formField} ${styles.grantForm}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        const submitted = revision.current;
        setSuccess(undefined);
        void add(
          account,
          role,
          expiry === null ? null : new Date(expiry).toISOString(),
        ).then(
          () => {
            setSuccess({ account, role });
            if (submitted === revision.current) {
              setEmail("");
              setExpires("");
              setRole("viewer");
            }
          },
          () => {
            /* The owning mutation displays the error and keeps the input intact. */
          },
        );
      }}
    >
      <label>
        {t("collaboration.username_or_verified_email")}
        <input
          className="field"
          type="text"
          required
          value={email}
          onChange={(event) => {
            revision.current++;
            setEmail(event.target.value);
            setSuccess(undefined);
          }}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
        />
      </label>
      <label>
        {t("collaboration.access")}
        <select
          className="field"
          value={role}
          onChange={(event) => {
            revision.current++;
            setRole(event.target.value as typeof role);
            setSuccess(undefined);
          }}
        >
          <RoleOptions />
        </select>
      </label>
      {space === undefined && (
        <label>
          {t("sharing.expiry")}
          <input
            className="field"
            type="datetime-local"
            min={localMinute()}
            value={expires}
            aria-invalid={past || undefined}
            aria-describedby={past ? expiryError : undefined}
            onChange={(event) => {
              revision.current++;
              setSuccess(undefined);
              setExpires(event.target.value);
            }}
          />
          <small>
            {t("sharing.expiry_zone", {
              zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            })}
          </small>
          {past && (
            <small id={expiryError} className="error" role="alert">
              {t("sharing.expiry_past")}
            </small>
          )}
        </label>
      )}
      {space !== undefined && account && (
        <p role="status">
          {t(
            role === "editor"
              ? "collaboration.space_edit"
              : "collaboration.space_view",
            { recipient: account, space },
          )}
        </p>
      )}
      {space === undefined && account && (
        <div role="status">
          <p>
            {t(
              role === "editor"
                ? "collaboration.preview_editor"
                : "collaboration.preview_viewer",
              { recipient: account },
            )}
          </p>
          <p>{t("collaboration.preview_scope")}</p>
        </div>
      )}
      <button disabled={!ready}>
        {pending
          ? t("collaboration.adding")
          : space !== undefined
            ? t("collaboration.add_to_space")
            : t("collaboration.give_access")}
      </button>
      {success && (
        <p role="status">
          {t("collaboration.granted", {
            recipient: success.account,
            role: choiceLabel(success.role),
          })}
        </p>
      )}
    </form>
  );
}
function Grants({
  grants,
  loading,
  changeRole,
  changing,
  remove,
  removal,
  pending,
}: {
  /** Undefined until the list has loaded. */
  grants?: AccessGrant[];
  loading: boolean;
  changeRole?: (userId: string, role: GrantRole) => void;
  /** The role being saved: it shows before the server's list has caught up. */
  changing?: { userId: string; role: GrantRole };
  remove?: (userId: string) => void;
  /** What the person loses, said before removing. */
  removal: (recipient: string) => ReactNode;
  pending: boolean;
}) {
  useLanguage();
  const [confirm, dialog] = useConfirm();
  const { removing, fallback } = useRemovalFocus();
  if (!grants)
    return loading ? (
      <p role="status">{t("settingsaccess.loading_access")}</p>
    ) : null;
  const askRemove = async (
    grant: AccessGrant,
    recipient: string,
    opener: HTMLElement,
  ) => {
    if (
      await confirm({
        opener,
        title: t("collaboration.remove_access_for_value1", {
          value1: recipient,
        }),
        body: removal(grant.display_name || recipient),
        confirmLabel: t("collaboration.remove_access"),
        danger: true,
      })
    ) {
      removing(opener);
      remove?.(grant.user_id);
    }
  };
  return (
    <div ref={fallback} tabIndex={-1}>
      {!grants.length && (
        <p className="muted">{t("collaboration.not_shared")}</p>
      )}
      <ul className={styles.grantList} data-rows>
        {grants.map((grant) => {
          const recipient = grant.username || grant.email || grant.user_id;
          return (
            <li key={grant.user_id}>
              <div className={styles.grantIdentity}>
                {grant.display_name || recipient}
                {grant.display_name && (grant.username || grant.email) && (
                  <small>{recipient}</small>
                )}
                {grant.expires_at && (
                  <small>
                    {t("sharing.expires", {
                      date: new Date(grant.expires_at).toLocaleString(
                        getLanguage(),
                      ),
                    })}
                  </small>
                )}
                {(!changeRole || grant.role === "owner") && (
                  <small>{choiceLabel(grant.role)}</small>
                )}
              </div>
              {changeRole && grant.role !== "owner" && (
                <select
                  className="field"
                  aria-label={t("collaboration.access_for_value1", {
                    value1: recipient,
                  })}
                  disabled={pending}
                  value={
                    changing?.userId === grant.user_id
                      ? changing.role
                      : grant.role
                  }
                  onChange={(event) =>
                    changeRole(grant.user_id, event.target.value as GrantRole)
                  }
                >
                  <RoleOptions />
                </select>
              )}
              {remove && grant.role !== "owner" && (
                <button
                  data-remove
                  disabled={pending}
                  onClick={(event) =>
                    void askRemove(grant, recipient, event.currentTarget)
                  }
                  aria-label={t("collaboration.remove_access_for_value1", {
                    value1: recipient,
                  })}
                >
                  {t("collaboration.remove_access")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {dialog}
    </div>
  );
}

function WorkspaceSelect({
  label,
  workspaces,
  active,
  pending,
  select,
  rail = false,
}: {
  label: string;
  workspaces: Workspace[];
  active?: string;
  pending: boolean;
  select: (workspace: Workspace) => void;
  rail?: boolean;
}) {
  useLanguage();
  return (
    <label className={rail ? styles.railWorkspace : styles.formField}>
      <span className={rail ? "rail-label" : undefined}>{label}</span>
      <select
        className="field"
        aria-label={label}
        value={active ?? ""}
        disabled={pending || !workspaces.length}
        onChange={(event) => {
          const workspace = workspaces.find(
            (space) => space.id === event.target.value,
          );
          if (workspace) select(workspace);
        }}
      >
        {workspaces.map((space) => (
          <option value={space.id} key={space.id}>
            {space.personal ? t("collaboration.personal") : space.name} ·{" "}
            {choiceLabel(space.role)}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SpacesPanel() {
  useLanguage();
  const hosted = useHosted();
  return hosted ? (
    <HostedSpaces />
  ) : (
    <>
      <h1>{t("collaboration.spaces")}</h1>
      <p>{t("collaboration.your_notes_are_in_your_personal_space_shared")}</p>
    </>
  );
}
function HostedSpaces() {
  useLanguage();
  useOwner();
  const session = currentSession();
  const role = useWorkspaceRole();
  const client = useQueryClient();
  const [, navigate] = useLocation();
  const [name, setName] = useState("");
  const spaces = useQuery({
    queryKey: ["workspaces"],
    queryFn: api.workspaces,
  });
  const workspace = spaces.data?.workspaces.find(
    (space) => space.id === session?.workspace_id,
  );
  const members = useQuery({
    queryKey: ["workspace-members", workspace?.id],
    queryFn: () => api.workspaceMembers(workspace!.id),
    enabled: !!workspace && !workspace.personal,
  });
  const create = useMutation({
    mutationFn: () => api.createWorkspace(name.trim()),
    onSuccess: async (value) => {
      setName("");
      await switchWorkspace(value);
    },
  });
  const change = useMutation({
    mutationFn: switchWorkspace,
    onSuccess: () => navigate("/"),
  });
  const refreshMembers = () =>
    client.invalidateQueries({
      queryKey: ["workspace-members", workspace?.id],
    });
  const add = useMutation({
    mutationFn: ({ email, role }: { email: string; role: GrantRole }) =>
      api.addWorkspaceMember(workspace!.id, email, role),
    onSuccess: refreshMembers,
  });
  const edit = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: GrantRole }) =>
      api.changeWorkspaceMemberRole(workspace!.id, userId, role),
    onSettled: refreshMembers,
  });
  const remove = useMutation({
    mutationFn: (userId: string) =>
      api.removeWorkspaceMember(workspace!.id, userId),
    onSuccess: refreshMembers,
  });
  const personal = spaces.data?.workspaces.find((space) => space.personal);
  const leave = useMutation({
    mutationFn: async () => {
      await api.removeWorkspaceMember(workspace!.id, session!.user_id!);
      await switchWorkspace(personal!);
    },
    onSuccess: () => navigate("/"),
  });
  const [confirm, dialog] = useConfirm();
  const accessPending = add.isPending || edit.isPending || remove.isPending;
  return (
    <>
      <h1>{t("collaboration.spaces")}</h1>
      <p className="muted">
        {t("collaboration.keep_your_own_notes_in_your_personal_space")}
      </p>
      <WorkspaceSelect
        label={t("collaboration.current_space")}
        workspaces={spaces.data?.workspaces ?? []}
        active={session?.workspace_id}
        pending={change.isPending || create.isPending}
        select={(space) => change.mutate(space)}
      />
      {workspace && !workspace.personal && (
        <>
          <FollowSpace />
          <div className={styles.between}>
            <h2>{t("collaboration.members")}</h2>
            <Link href="/" className="button">
              {t("app.all_notes")}
            </Link>
          </div>
          <Grants
            key={workspace.id}
            grants={members.data?.members}
            loading={members.isPending}
            changeRole={
              role === "owner"
                ? (userId, role) => edit.mutate({ userId, role })
                : undefined
            }
            changing={edit.isPending ? edit.variables : undefined}
            remove={role === "owner" ? (id) => remove.mutate(id) : undefined}
            removal={(recipient) =>
              t("collaboration.remove_from_space", {
                recipient,
                space: workspace.name,
              })
            }
            pending={accessPending}
          />
          {role === "owner" && (
            <GrantForm
              key={workspace.id}
              space={workspace.name}
              add={(email, role) => add.mutateAsync({ email, role })}
              disabled={edit.isPending || remove.isPending}
              pending={add.isPending}
            />
          )}
          {workspace.role !== "owner" && personal && session?.user_id && (
            <button
              disabled={leave.isPending || change.isPending}
              onClick={async (event) => {
                if (
                  await confirm({
                    opener: event.currentTarget,
                    title: t("collaboration.leave_space"),
                    body: t("collaboration.leave_space_body", {
                      space: workspace.name,
                    }),
                    confirmLabel: t("collaboration.leave_space"),
                    danger: true,
                  })
                )
                  leave.mutate();
              }}
            >
              {t("collaboration.leave_space")}
            </button>
          )}
          {dialog}
        </>
      )}
      <h2>{t("collaboration.create_a_shared_space")}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <label className={styles.formField}>
          {t("collaboration.space_name")}
          <input
            className="field"
            required
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <button disabled={create.isPending || !name.trim()}>
          {create.isPending
            ? t("collaboration.creating")
            : t("collaboration.create_shared_space")}
        </button>
      </form>
      {role === "owner" && <OutgoingShares />}
      <ErrorLine error={spaces.error} onRetry={spaces.refetch} />
      <ErrorLine error={members.error} onRetry={members.refetch} />
      <ErrorLine error={lastError(create, change, add, edit, remove, leave)} />
    </>
  );
}
export function ShareNote({
  id,
  title,
}: {
  id: string;
  title?: string | null;
}) {
  useLanguage();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const hosted = useHosted();
  const role = useWorkspaceRole();
  return hosted && role === "owner" ? (
    <>
      <button ref={trigger} className="button" onClick={() => setOpen(true)}>
        {t("collaboration.share")}
      </button>
      {open && (
        <NoteShareDialog
          id={id}
          title={title}
          opener={trigger.current}
          close={() => setOpen(false)}
        />
      )}
    </>
  ) : null;
}
function NoteShareDialog({
  id,
  title,
  opener,
  close,
}: {
  id: string;
  title?: string | null;
  opener: HTMLElement | null;
  close: () => void;
}) {
  useLanguage();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["note-shares", id],
    queryFn: () => api.noteShares(id),
  });
  const refreshShares = () =>
    client.invalidateQueries({ queryKey: ["note-shares", id] });
  const add = useMutation({
    mutationFn: ({
      email,
      role,
      expires_at,
    }: {
      email: string;
      role: GrantRole;
      expires_at?: string | null;
    }) =>
      expires_at
        ? api.shareNote(id, email, role, expires_at)
        : api.shareNote(id, email, role),
    onSuccess: refreshShares,
  });
  const edit = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: GrantRole }) =>
      api.changeNoteShareRole(id, userId, role),
    onSettled: refreshShares,
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.unshareNote(id, userId),
    onSuccess: refreshShares,
  });
  const accessPending = add.isPending || edit.isPending || remove.isPending;
  return (
    <Dialog
      title={t("collaboration.share_this_note")}
      opener={opener}
      onClose={close}
      footer={<button onClick={close}>{t("collaboration.done")}</button>}
    >
      <NoteAudience />
      <p>{t("audience.private")}</p>
      <p>{t("collaboration.give_an_existing_account_access_to_this_note")}</p>
      <Grants
        grants={query.data?.shares}
        loading={query.isPending}
        changeRole={(userId, role) => edit.mutate({ userId, role })}
        changing={edit.isPending ? edit.variables : undefined}
        remove={(userId) => remove.mutate(userId)}
        removal={(recipient) => (
          <>
            <p>
              {t("collaboration.remove_from_note", {
                recipient,
                note: title || t("vocabulary.untitled_note"),
              })}
            </p>
            <p>{t("sharing.membership_remains")}</p>
          </>
        )}
        pending={accessPending}
      />
      <GrantForm
        add={(email, role, expires_at) =>
          add.mutateAsync({ email, role, expires_at })
        }
        disabled={
          edit.isPending || remove.isPending || query.isPending || query.isError
        }
        pending={add.isPending}
      />
      <ErrorLine error={query.error} onRetry={query.refetch} />
      <ErrorLine error={lastError(add, edit, remove)} />
    </Dialog>
  );
}

export function SpaceSwitcher({ close }: { close: () => void }) {
  useLanguage();
  const spaces = useQuery({
    queryKey: ["workspaces"],
    queryFn: api.workspaces,
  });
  useOwner();
  const [, navigate] = useLocation();
  const change = useMutation({
    mutationFn: switchWorkspace,
    onSuccess: () => {
      close();
      navigate("/");
    },
    onError: close,
  });
  return spaces.data && spaces.data.workspaces.length > 1 ? (
    <WorkspaceSelect
      rail
      label={t("collaboration.switch_space")}
      workspaces={spaces.data.workspaces}
      active={currentSession()?.workspace_id}
      pending={change.isPending}
      select={(space) => change.mutate(space)}
    />
  ) : null;
}
