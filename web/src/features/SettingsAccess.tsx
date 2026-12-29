import { t, useLanguage } from "../lib/i18n";
import { useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { api } from "../lib/api";
import { CopyButton } from "./CopyButton";
import { useRemovalFocus } from "./focus";
import { agentSnippets } from "./agentSnippets";
import { useConfirm } from "../components/core/ConfirmDialog";
import type { Credential, Meta, TokenInput } from "../lib/types";
import { Dialog } from "./Dialog";
import styles from "./Feature.module.css";
import { PairDevice } from "./PairDevice";
import { browserName, formatWhen, localMinute } from "./format";
import { ErrorLine } from "./SettingsParts";
const clientNames: () => Record<string, string> = () => ({
  script: t("settingsaccess.script_or_other_tool"),
  codex: "Codex",
  "claude-code": "Claude Code",
  monitor: t("settingsaccess.status_monitor"),
});
const scopeNames: () => Record<string, string> = () => ({
  read: t("settingsaccess.reads_notes"),
  write: t("settingsaccess.reads_and_writes_notes"),
  status: t("settingsaccess.status_only"),
});
function credentialName(c: Credential) {
  return c.kind === "session" ? browserName(c.name) : c.name;
}
export function credentialFacts(
  c: Pick<
    Credential,
    "kind" | "client" | "scope" | "private_ok" | "external_ok"
  >,
) {
  // Private and external-note limits only exist on access tokens.
  if (c.kind === "pat")
    return [
      clientNames()[c.client ?? ""] ?? c.client,
      scopeNames()[c.scope] ?? c.scope,
      c.scope === "status"
        ? null
        : c.private_ok
          ? t("settingsaccess.includes_private_notes")
          : t("settingsaccess.excludes_private_notes"),
      c.scope === "status"
        ? null
        : c.external_ok
          ? t("settingsaccess.includes_external_notes")
          : t("settingsaccess.excludes_external_notes"),
    ]
      .filter(Boolean)
      .join(" · ");
  return c.kind === "device" ? t("settingsaccess.android_app") : null;
}
function credentialUse(c: Credential) {
  const used = c.current
    ? t("settingsaccess.active_now")
    : c.last_used_at
      ? t("settingsaccess.last_used_value1", {
          value1: formatWhen(c.last_used_at),
        })
      : c.kind === "pat"
        ? t("settingsaccess.not_used_yet")
        : t("settingsaccess.signed_in_value1", {
            value1: formatWhen(c.created_at),
          });
  return c.expires_at
    ? t("settingsaccess.expires", {
        usage: used,
        date: formatWhen(c.expires_at),
      })
    : used;
}
function CredentialRows({ kind }: { kind: "tokens" | "devices" }) {
  useLanguage();
  const query = useQuery({
    queryKey: ["credentials"],
    queryFn: api.credentials,
  });
  const client = useQueryClient();
  const [confirm, dialog] = useConfirm();
  const { removing, fallback } = useRemovalFocus();
  const mutation = useMutation({
    mutationFn: (credential: Credential) => api.revokeCredential(credential.id),
    onSuccess: (_, credential) => {
      if (credential.current) location.assign("/");
      void client.invalidateQueries({ queryKey: ["credentials"] });
    },
  });
  const items =
    query.data?.filter((c) =>
      kind === "tokens"
        ? c.kind === "pat"
        : ["session", "device"].includes(c.kind),
    ) ?? [];
  const revoke = async (c: Credential, opener: HTMLElement) => {
    if (
      await confirm({
        opener,
        title: t("settingsaccess.revoke_value1", { value1: credentialName(c) }),
        body: t(
          c.kind === "pat"
            ? "settingsaccess.revoke_token"
            : c.current
              ? "settingsaccess.revoke_current"
              : "settingsaccess.revoke_device",
        ),
        confirmLabel: t("settingsaccess.revoke_access"),
        danger: true,
      })
    ) {
      removing(opener);
      mutation.mutate(c);
    }
  };
  return (
    <>
      {query.isPending ? (
        <p>{t("settingsaccess.loading_access")}</p>
      ) : items.length ? (
        <ul className={styles.list} data-rows>
          {items.map((c) => {
            const facts = credentialFacts(c);
            return (
              <li className={styles.plugin} key={c.id}>
                <div className={styles.between}>
                  <div>
                    {c.expires_at &&
                      Date.parse(c.expires_at) > Date.now() &&
                      Date.parse(c.expires_at) - Date.now() < 7 * 86400000 && (
                        <p role="status">{t("access.expires_soon")}</p>
                      )}
                    <strong title={c.kind === "session" ? c.name : undefined}>
                      {credentialName(c)}
                    </strong>
                    {facts && <p>{facts}</p>}
                    <div className={styles.facts}>
                      {c.current && t("settingsaccess.this_browser")}
                      {credentialUse(c)}
                    </div>
                  </div>
                  <div className={styles.actions}>
                    <button
                      data-remove
                      aria-label={t("settingsaccess.revoke_value1_2", {
                        value1: credentialName(c),
                      })}
                      disabled={mutation.isPending}
                      onClick={(e) => void revoke(c, e.currentTarget)}
                    >
                      {t("settingsaccess.revoke")}
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : query.isSuccess ? (
        <p className="muted" ref={fallback} tabIndex={-1}>
          {kind === "tokens"
            ? t("settingsaccess.no_access_tokens_yet")
            : t("settingsaccess.no_other_devices")}
        </p>
      ) : null}
      <ErrorLine error={query.error} onRetry={query.refetch} />
      <ErrorLine error={mutation.error} />
      {dialog}
    </>
  );
}
export function Devices() {
  useLanguage();
  return (
    <>
      <h1>{t("settings.devices")}</h1>
      <p className="muted">
        {t(
          "settingsaccess.every_browser_session_and_connected_device_with_its",
        )}
      </p>
      <CredentialRows kind="devices" />
      <PairDevice />
    </>
  );
}
function TokenCreator({
  meta,
  connect = false,
}: {
  meta?: Meta;
  connect?: boolean;
}) {
  useLanguage();
  const formId = useId();
  const expiryError = useId();
  const [open, setOpen] = useState(false);
  const creator = useRef<HTMLButtonElement>(null);
  const submitting = useRef(false);
  const [secret, setSecret] = useState<{
    value: string;
    client: TokenInput["client"];
    scope: TokenInput["scope"];
  } | null>(null);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"read" | "write" | "status">("read");
  const [clientName, setClientName] = useState<TokenInput["client"]>("script");
  const [privateOk, setPrivate] = useState(false);
  const [externalOk, setExternal] = useState(false);
  const [expires, setExpires] = useState("");
  const [duration, setDuration] = useState("30");
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: async (input: TokenInput) => {
      const data = await api.createToken(input);
      // Keep the one-time value out of QueryClient mutation data.
      setSecret({
        value: data.token,
        client: input.client,
        scope: input.scope,
      });
      setOpen(false);
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["credentials"] });
    },
    onSettled: () => {
      submitting.current = false;
    },
  });
  const past = !!expires && !(new Date(expires).getTime() > Date.now());
  const ready =
    !create.isPending &&
    !!name.trim() &&
    (duration !== "custom" || (!!expires && !past));
  const close = () => {
    if (!submitting.current) setOpen(false);
  };
  const buttonText = t(
    connect ? "settingsaccess.connect_agent" : "settingsaccess.create_token",
  );
  return (
    <>
      <button
        ref={creator}
        className="primary"
        onClick={() => {
          create.reset();
          setName("");
          setClientName(connect && meta?.mcp_url ? "codex" : "script");
          setScope("read");
          setPrivate(false);
          setExternal(false);
          setExpires("");
          setDuration("30");
          setOpen(true);
        }}
      >
        {buttonText}
      </button>
      {open && (
        <Dialog
          title={t(
            connect
              ? "settingsaccess.connect_agent"
              : "settingsaccess.create_an_access_token",
          )}
          opener={creator.current}
          onClose={close}
          footer={
            <>
              <button disabled={create.isPending} onClick={close}>
                {t("profilepanel.cancel")}
              </button>
              <button
                className="primary"
                type="submit"
                form={formId}
                disabled={!ready}
              >
                {create.isPending
                  ? t("collaboration.creating")
                  : t("settingsaccess.create_token")}
              </button>
            </>
          }
        >
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (!ready || submitting.current) return;
              submitting.current = true;
              create.mutate({
                name: name.trim(),
                scope,
                client: clientName,
                private_ok: scope !== "status" && privateOk,
                external_ok: scope !== "status" && externalOk,
                expires_at:
                  duration === "never"
                    ? null
                    : duration === "custom"
                      ? new Date(expires).toISOString()
                      : new Date(
                          Date.now() + Number(duration) * 86400000,
                        ).toISOString(),
              });
            }}
          >
            <fieldset
              disabled={create.isPending}
              className={styles.tokenFields}
            >
              <label className={styles.formField}>
                {t("settingsaccess.name")}
                <input
                  className="field"
                  value={name}
                  maxLength={120}
                  required
                  autoFocus
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className={styles.formField}>
                {t("settingsaccess.client")}
                <select
                  className="field"
                  value={clientName}
                  onChange={(e) => {
                    const next = e.target.value as TokenInput["client"];
                    setClientName(next);
                    setScope(next === "monitor" ? "status" : "read");
                    setPrivate(false);
                    setExternal(false);
                  }}
                >
                  {Object.entries(clientNames())
                    .filter(
                      ([value]) =>
                        !connect ||
                        !!meta?.mcp_url ||
                        value === "script" ||
                        value === "monitor",
                    )
                    .map(([value, title]) => (
                      <option key={value} value={value}>
                        {title}
                      </option>
                    ))}
                </select>
              </label>
              <label className={styles.formField}>
                {t("settingsaccess.scope")}
                <select
                  className="field"
                  value={scope}
                  disabled={clientName === "monitor"}
                  onChange={(e) => setScope(e.target.value as typeof scope)}
                >
                  <option value="read">{t("settingsaccess.read_notes")}</option>
                  <option value="write">
                    {t("settingsaccess.read_and_write_notes")}
                  </option>
                  <option value="status">
                    {t("settingsaccess.status_only_no_note_text")}
                  </option>
                </select>
              </label>
              {scope !== "status" && (
                <>
                  <label className={styles.row}>
                    <input
                      type="checkbox"
                      checked={privateOk}
                      onChange={(e) => setPrivate(e.target.checked)}
                    />
                    {t("settingsaccess.include_private_notes")}
                  </label>
                  <label className={styles.row}>
                    <input
                      type="checkbox"
                      checked={externalOk}
                      onChange={(e) => setExternal(e.target.checked)}
                    />
                    {t("settingsaccess.include_external_origin_notes")}
                  </label>
                </>
              )}
              <p role="status">
                {credentialFacts({
                  kind: "pat",
                  client: clientName,
                  scope,
                  private_ok: privateOk,
                  external_ok: externalOk,
                })}
                .
              </p>
              {scope !== "status" && !externalOk && (
                <p className="muted">{t("access.externalHint")}</p>
              )}
              <div className={styles.formField}>
                <label>
                  {t("access.duration")}
                  <select
                    className="field"
                    value={duration}
                    onChange={(event) => setDuration(event.target.value)}
                  >
                    <option value="7">{t("access.seven_days")}</option>
                    <option value="30">{t("access.thirty_days")}</option>
                    <option value="90">{t("access.ninety_days")}</option>
                    <option value="custom">{t("access.custom")}</option>
                    <option value="never">{t("access.never")}</option>
                  </select>
                </label>
                {duration === "custom" && (
                  <label>
                    {t("settingsaccess.expires_at")}
                    <input
                      className="field"
                      type="datetime-local"
                      min={localMinute()}
                      required
                      value={expires}
                      aria-invalid={past || undefined}
                      aria-describedby={past ? expiryError : undefined}
                      onChange={(e) => setExpires(e.target.value)}
                    />
                    <small>
                      {Intl.DateTimeFormat().resolvedOptions().timeZone}
                    </small>
                    {past && (
                      <small id={expiryError} className="error" role="alert">
                        {t("access.expiry_past")}
                      </small>
                    )}
                  </label>
                )}
                <small>
                  {duration === "never" && t("access.no_expiry_help")}
                </small>
              </div>
            </fieldset>
          </form>
          <ErrorLine error={create.error} />
        </Dialog>
      )}
      {secret && (
        <Dialog
          title={t("settingsaccess.copy_your_token_now")}
          dismissible={false}
          onClose={() => setSecret(null)}
          footer={
            <>
              <CopyButton
                text={secret.value}
                label={t("settingsaccess.copy_token")}
              />
              <button className="primary" onClick={() => setSecret(null)}>
                {t("collaboration.done")}
              </button>
            </>
          }
        >
          <p>{t("settingsaccess.this_is_the_only_time_it_will_be")}</p>
          <pre className={styles.copy}>{secret.value}</pre>
          {meta && (
            <>
              <p>{t("settingsaccess.set_token_environment")}</p>
              <AgentInstructions
                meta={meta}
                client={secret.scope === "status" ? "monitor" : secret.client}
              />
            </>
          )}
        </Dialog>
      )}
    </>
  );
}
export function Tokens() {
  useLanguage();
  const meta = useQuery({ queryKey: ["meta"], queryFn: api.meta });
  return (
    <>
      <h1>{t("settings.access_tokens")}</h1>
      <p className="muted">
        {t("settingsaccess.create_a_separate_token_for_each_agent_or")}
      </p>
      <TokenCreator meta={meta.data} />
      <CredentialRows kind="tokens" />
    </>
  );
}

function CopySnippet({ title, text }: { title: string; text: string }) {
  useLanguage();
  return (
    <>
      <h2>{title}</h2>
      <pre className={styles.copy}>{text}</pre>
      <CopyButton
        text={text}
        label={t("settingsaccess.copy_instructions")}
        about={title}
      />
    </>
  );
}
function AgentInstructions({
  meta,
  client,
}: {
  meta: Meta;
  client: TokenInput["client"];
}) {
  const snippets = agentSnippets(meta.public_url, meta.mcp_url ?? "");
  if ((client === "codex" || client === "claude-code") && !meta.mcp_url)
    return <p>{t("settingsaccess.mcp_is_disabled_by_the_operator")}</p>;
  if (client === "codex")
    return (
      <>
        <CopySnippet
          title={t("settingsaccess.codex_codex_config_toml")}
          text={snippets.codex}
        />
        <p className={styles.facts}>
          {t("settingsaccess.read_tools_can_run_directly_other_tools_ask")}{" "}
          <a
            href="https://learn.chatgpt.com/docs/extend/mcp"
            target="_blank"
            rel="noreferrer"
          >
            {t("settingsaccess.official_codex_mcp_setup")}
          </a>
        </p>
      </>
    );
  if (client === "claude-code")
    return (
      <>
        <CopySnippet
          title={t("settingsaccess.claude_code_mcp_json")}
          text={snippets.claude}
        />
        <p className={styles.facts}>
          {t("settingsaccess.the_token_is_expanded_from_your_environment_when")}{" "}
          <a
            href="https://code.claude.com/docs/en/mcp#environment-variable-expansion-in-mcp-json"
            target="_blank"
            rel="noreferrer"
          >
            {t("settingsaccess.claude_code_mcp_setup")}
          </a>
        </p>
      </>
    );
  return (
    <>
      <CopySnippet
        title={t(
          client === "monitor"
            ? "settingsaccess.status_monitor"
            : "settingsaccess.scripts_http_api",
        )}
        text={client === "monitor" ? snippets.monitor : snippets.script}
      />
      <p className={styles.facts}>
        {t("settingsaccess.send_tokens_in_the_authorization_header")}{" "}
        <a href="/api/v1/docs">{t("settingsaccess.api_reference")}</a>
      </p>
    </>
  );
}

export function Agents() {
  useLanguage();
  const query = useQuery({ queryKey: ["meta"], queryFn: api.meta });
  const meta = query.data;
  return (
    <>
      <h1>{t("settings.agents")}</h1>
      <p className="muted">{t("settingsaccess.agents_explanation")}</p>
      {meta ? (
        <>
          <TokenCreator meta={meta} connect />
          <p>
            <Link href="/settings/tokens">{t("settings.access_tokens")}</Link>
          </p>
          {meta.mcp_url ? (
            <>
              <AgentInstructions meta={meta} client="codex" />
              <AgentInstructions meta={meta} client="claude-code" />
            </>
          ) : (
            <p>{t("settingsaccess.mcp_is_disabled_by_the_operator")}</p>
          )}
          <AgentInstructions meta={meta} client="script" />
          <AgentInstructions meta={meta} client="monitor" />
        </>
      ) : query.isPending ? (
        <p>{t("settingsaccess.loading_connection_details")}</p>
      ) : null}
      <ErrorLine error={query.error} onRetry={query.refetch} />
    </>
  );
}
