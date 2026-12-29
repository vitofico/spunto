import { AIUsageEstimate } from "./AIUsageEstimate";
import { ErrorLine, lastError } from "./SettingsParts";
import { getLanguage, t, useLanguage } from "../lib/i18n";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fold } from "../lib/text";
import { api } from "../lib/api";
import { useHosted, useWorkspaceRole } from "../lib/query";
import type {
  AIAllowanceAction,
  AICapability,
  AIHealth,
  AIModelChoice,
  AIModelInventory,
  AIModelSelection,
  AIModelSelections,
  AIQuota,
  AIStatus,
  Plugin,
  VectorStatus,
} from "../lib/types";
import styles from "./Feature.module.css";

const capabilities: () => [AICapability, string][] = () => [
  ["chat", t("aisettings.chat")],
  ["embed", t("aisettings.embeddings")],
  ["transcribe", t("aisettings.transcription")],
  ["vision", t("aisettings.vision")],
];
function sameModel(a?: AIModelChoice, b?: AIModelChoice) {
  return a?.profile === b?.profile && a?.model === b?.model;
}
function sameSelections(a: AIModelSelections, b: AIModelSelections) {
  return capabilities().every(([capability]) =>
    sameModel(a[capability], b[capability]),
  );
}
function modelValue(choice?: AIModelChoice) {
  return choice ? JSON.stringify([choice.profile, choice.model]) : "";
}
type InventoryModel = AIModelInventory["profiles"][number]["models"][number];
const providerLabels = new Map([
  ["anthropic", "Anthropic"],
  ["ollama", "Ollama"],
  ["openai", "OpenAI"],
]);
function routerLabel(provider: string) {
  return `${providerLabels.get(provider) ?? provider} · Svincolo`;
}
function modelLabel(id: string, model?: InventoryModel) {
  return model?.upstream_model ? `${id} · ${model.upstream_model}` : id;
}
function unverified(model: InventoryModel, capability: AICapability) {
  return (
    model.capabilities === null ||
    (capability === "vision" && model.vision_unverified === true)
  );
}
function supports(model: InventoryModel, capability: AICapability) {
  return (
    unverified(model, capability) || model.capabilities?.includes(capability)
  );
}
function AIModelSettings({
  ai,
  selection,
  onSaved,
}: {
  ai: AIStatus;
  selection: AIModelSelection;
  onSaved: () => void;
}) {
  useLanguage();
  const client = useQueryClient();
  const canManage = ai.can_manage === true;
  const inventory = useQuery({
    queryKey: ["ai-models"],
    queryFn: api.aiModels,
    enabled: canManage,
  });
  const [draft, setDraft] = useState(() => ({
    revision: selection.revision,
    saved: selection.selections,
    selections: selection.selections,
  }));
  const changed = capabilities().filter(
    ([key]) => !sameModel(draft.selections[key], draft.saved[key]),
  );
  const dirty = changed.length > 0;
  const [filters, setFilters] = useState<Partial<Record<AICapability, string>>>(
    {},
  );
  useEffect(() => {
    setDraft((previous) =>
      sameSelections(previous.selections, previous.saved)
        ? {
            revision: selection.revision,
            saved: selection.selections,
            selections: selection.selections,
          }
        : previous,
    );
  }, [selection]);
  const accept = (status: AIStatus) => {
    client.setQueryData(["ai"], status);
    if (status.model_selection)
      setDraft({
        revision: status.model_selection.revision,
        saved: status.model_selection.selections,
        selections: status.model_selection.selections,
      });
  };
  const save = useMutation({
    mutationFn: (body: { revision: string; selections: AIModelSelections }) =>
      api.saveAIModels(body),
    onMutate: () => client.cancelQueries({ queryKey: ["ai"] }),
    onSuccess: (status) => {
      accept(status);
      void client.resetQueries({ queryKey: ["ask-models"] });
      for (const key of [
        "ai",
        "catalog",
        "manifest",
        "meta",
        "status",
        "search",
        "plugin-panel",
      ])
        void client.invalidateQueries({ queryKey: [key] });
      onSaved();
    },
  });
  const reload = useMutation({
    mutationFn: api.ai,
    onSuccess: (status) => {
      accept(status);
      save.reset();
    },
  });
  const busy = save.isPending || reload.isPending;
  const valid = capabilities().every(([capability]) => {
    const choice = draft.selections[capability];
    if (!choice || sameModel(choice, draft.saved[capability])) return true;
    return inventory.data?.profiles
      .find((profile) => profile.profile === choice.profile)
      ?.models.some(
        (model) => model.id === choice.model && supports(model, capability),
      );
  });
  return (
    <form
      className={styles.modelSettings}
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (canManage && dirty && valid && !busy)
          save.mutate({
            revision: draft.revision,
            selections: draft.selections,
          });
      }}
    >
      <div className={styles.sectionHeading}>
        <h2>{t("aisettings.models")}</h2>
        {canManage && (
          <button
            type="button"
            disabled={busy || inventory.isFetching}
            onClick={() => void inventory.refetch()}
          >
            {inventory.isFetching
              ? t("aisettings.loading_models")
              : t("aisettings.refresh_models")}
          </button>
        )}
      </div>
      <p className="muted">
        {t("aisettings.model_choices_apply_to_this_space_selecting_a")}
      </p>
      {!canManage && (
        <p>{t("aisettings.only_a_space_owner_can_change_models")}</p>
      )}
      {inventory.error && (
        <p role="alert" className="error">
          {t("aisettings.could_not_load_available_models_your_saved_choices")}
        </p>
      )}
      {ai.profiles.map((profile) =>
        inventory.data?.profiles.find((item) => item.profile === profile.name)
          ?.error ? (
          <p key={profile.name} role="alert" className="error">
            {t("aisettings.provider_failed", { provider: profile.name })}
          </p>
        ) : null,
      )}
      {capabilities().map(([capability, title]) => {
        const override = draft.selections[capability];
        const effective = override ?? selection.defaults[capability];
        const provider = ai.profiles.find(
          (item) => item.name === effective?.profile,
        );
        const profileInventory = inventory.data?.profiles.find(
          (item) => item.profile === effective?.profile,
        );
        const model = profileInventory?.models.find(
          (item) => item.id === effective?.model && supports(item, capability),
        );
        const currentModel =
          provider?.[`${capability}_model`] === effective?.model;
        const locality =
          model?.leaves_network ??
          (currentModel ? provider?.leaves_network?.[capability] : undefined);
        const inherited = selection.defaults[capability];
        const inheritedModel = inventory.data?.profiles
          .find((item) => item.profile === inherited?.profile)
          ?.models.find((item) => item.id === inherited?.model);
        const seen = new Set<number>();
        const verifiedVision = new Set(
          capability === "vision"
            ? inventory.data?.profiles.flatMap(({ models }) =>
                models.flatMap(({ route_group, capabilities }) =>
                  route_group !== undefined && capabilities?.includes("vision")
                    ? [route_group]
                    : [],
                ),
              )
            : [],
        );
        const preferred = (profile: AIStatus["profiles"][number]) =>
          profile.name === effective?.profile
            ? 0
            : profile.name === inherited?.profile
              ? 1
              : profile[`${capability}_model`]
                ? 2
                : 3;
        const groups = new Map<
          string,
          { profile: string; model: InventoryModel }[]
        >();
        for (const profile of [...ai.profiles].sort(
          (a, b) => preferred(a) - preferred(b),
        )) {
          const models = inventory.data?.profiles.find(
            (item) => item.profile === profile.name,
          )?.models;
          for (const model of models ?? []) {
            if (!supports(model, capability)) continue;
            if (model.route_group !== undefined) {
              if (
                verifiedVision.has(model.route_group) &&
                unverified(model, capability) &&
                !sameModel(effective, {
                  profile: profile.name,
                  model: model.id,
                })
              )
                continue;
              if (seen.has(model.route_group)) continue;
              seen.add(model.route_group);
            }
            const label = model.router_provider
              ? routerLabel(model.router_provider)
              : profile.name === profile.provider
                ? profile.name
                : `${profile.name} · ${profile.provider}`;
            if (!groups.has(label)) groups.set(label, []);
            groups.get(label)!.push({ profile: profile.name, model });
          }
        }
        const previous = draft.saved[capability] ?? inherited;
        const edited = !sameModel(override, draft.saved[capability]);
        const eligible = Array.from(groups.values()).reduce(
          (sum, entries) => sum + entries.length,
          0,
        );
        const searchable = canManage && eligible > 8;
        const filter = filters[capability] ?? "";
        const term = searchable ? fold(filter.trim()) : "";
        const setFilter = (value: string) =>
          setFilters((previous) => ({ ...previous, [capability]: value }));
        let count = 0;
        for (const [label, entries] of groups) {
          const visible = entries.filter(({ profile, model }) => {
            const match =
              !term ||
              fold(
                [label, profile, model.id, modelLabel(model.id, model)].join(
                  " ",
                ),
              ).includes(term);
            if (match) count++;
            return match || sameModel(override, { profile, model: model.id });
          });
          if (visible.length) groups.set(label, visible);
          else groups.delete(label);
        }
        const unlisted =
          !!effective &&
          !!profileInventory &&
          !profileInventory.error &&
          !model;
        return (
          <div
            key={capability}
            className={`${styles.formField} ${styles.modelField}`}
          >
            <label htmlFor={`ai-model-${capability}`}>
              {t("aisettings.model_label", { capability: title })}
              {edited && <span aria-hidden="true"> •</span>}
            </label>
            {searchable && (
              <details>
                <summary>
                  {t("uxsettings.model")} · {eligible}
                </summary>
                <input
                  type="search"
                  className="field"
                  aria-label={t("uxsettings.model") + " · " + title}
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.preventDefault();
                  }}
                />
              </details>
            )}
            {term && (
              <div className={styles.between}>
                <small role="status">
                  {count
                    ? t("uxsettings.results") + " · " + count
                    : t("uxsettings.no_match")}
                </small>
                <button type="button" onClick={() => setFilter("")}>
                  {t("uxsettings.clear")}
                </button>
              </div>
            )}
            <select
              className="field"
              id={`ai-model-${capability}`}
              value={modelValue(override)}
              disabled={!canManage || busy}
              onChange={(event) => {
                const value = event.target.value;
                setDraft((previous) => {
                  const selections = { ...previous.selections };
                  if (value) {
                    const [profile, model] = JSON.parse(value) as [
                      string,
                      string,
                    ];
                    selections[capability] = { profile, model };
                  } else delete selections[capability];
                  return { ...previous, selections };
                });
                save.reset();
              }}
            >
              <option value="">
                {t("aisettings.server_default_choice", {
                  model: inherited
                    ? `${modelLabel(inherited.model, inheritedModel)} · ${inherited.profile}`
                    : t("aisettings.off"),
                })}
              </option>
              {override && !model && (
                <option value={modelValue(override)} disabled>
                  {override.model} · {override.profile} (
                  {unlisted
                    ? t("aisettings.not_listed_by_provider")
                    : t("aisettings.current_selection")}
                  )
                </option>
              )}
              {[...groups].map(([label, options]) => (
                <optgroup label={label} key={label}>
                  {options.map(({ profile, model }) => (
                    <option
                      key={modelValue({ profile, model: model.id })}
                      value={modelValue({
                        profile,
                        model: model.id,
                      })}
                    >
                      {modelLabel(model.id, model)}
                      {options.some(
                        (other) =>
                          other.profile !== profile &&
                          other.model.id === model.id,
                      )
                        ? ` · ${profile}`
                        : ""}
                      {unverified(model, capability)
                        ? t("aisettings.capability_unverified")
                        : ""}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {edited && canManage && (
              <div className={styles.between}>
                <small>
                  {t("uxsettings.was")} ·{" "}
                  {previous
                    ? previous.model + " · " + previous.profile
                    : t("aisettings.off")}
                </small>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={t("uxsettings.undo") + " · " + title}
                  onClick={() => {
                    setDraft((prev) => {
                      const selections = { ...prev.selections };
                      const saved = prev.saved[capability];
                      if (saved) selections[capability] = saved;
                      else delete selections[capability];
                      return { ...prev, selections };
                    });
                    save.reset();
                  }}
                >
                  {t("uxsettings.undo")}
                </button>
              </div>
            )}
            {effective && (
              <small>
                {modelLabel(effective.model, model)} {t("aisettings.at")}
                {model?.router_provider
                  ? routerLabel(model.router_provider)
                  : (provider?.base_url ?? effective.profile)}
                {locality === undefined
                  ? t("aisettings.network_locality_unavailable")
                  : locality
                    ? t("aisettings.outside_your_network")
                    : t("aisettings.on_your_network")}
                {model &&
                  unverified(model, capability) &&
                  t(
                    "aisettings.capability_not_reported_by_provider_check_providers_after",
                  )}
              </small>
            )}
            {unlisted && (
              <small>
                {t("aisettings.the_selected_model_is_not_listed_by_the")}
              </small>
            )}
            {capability === "embed" &&
              !sameModel(
                effective,
                draft.saved.embed ?? selection.defaults.embed,
              ) && (
                <div className="muted">
                  {t(
                    "aisettings.embedding_changes_rebuild_the_index_progress_appears_below",
                  )}
                  <AIUsageEstimate action="embed" />
                </div>
              )}
          </div>
        );
      })}
      {canManage && (
        <div className={styles.formActions}>
          <button className="primary" disabled={busy || !dirty || !valid}>
            {save.isPending
              ? t("aisettings.saving_models")
              : t("aisettings.save_models")}
          </button>
          <button
            type="button"
            disabled={busy || !Object.keys(draft.selections).length}
            onClick={() => {
              setDraft((previous) => ({ ...previous, selections: {} }));
              save.reset();
            }}
          >
            {t("aisettings.use_server_defaults")}
          </button>
          {dirty && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setDraft((prev) => ({ ...prev, selections: prev.saved }));
                save.reset();
                reload.reset();
              }}
            >
              {t("uxsettings.revert")}
            </button>
          )}
          {dirty && (
            <button
              type="button"
              disabled={busy}
              onClick={() => reload.mutate()}
            >
              {reload.isPending
                ? t("aisettings.reloading")
                : t("aisettings.discard_changes_and_reload")}
            </button>
          )}
        </div>
      )}
      {dirty && (
        <p role="status">
          {t("uxsettings.changes")} · {changed.length}
        </p>
      )}
      {save.isSuccess && (
        <p role="status">{t("aisettings.model_choices_saved")}</p>
      )}
      {save.error && (
        <p role="alert" className="error">
          {save.error.message}
        </p>
      )}
      {reload.error && (
        <p role="alert" className="error">
          {t("aisettings.could_not_reload_model_settings_your_choices_are")}
        </p>
      )}
    </form>
  );
}
const useAI = (enabled: boolean) =>
  useQuery({ queryKey: ["ai"], queryFn: api.ai, enabled });
/** Follows the index while it can move on, less often when nothing was added. */
function useIndexingAI() {
  const last = useRef({ at: 0, indexed: -1, wait: 3000 });
  return useQuery({
    queryKey: ["ai"],
    queryFn: api.ai,
    refetchInterval: ({ state }) => {
      const indexing = state.data?.indexing;
      if (
        !indexing?.enabled ||
        !indexing.available ||
        !indexing.routes.some((route) => route.indexed < route.total)
      )
        return false;
      if (last.current.at !== state.dataUpdatedAt) {
        const indexed = indexing.routes.reduce((n, r) => n + r.indexed, 0);
        last.current = {
          at: state.dataUpdatedAt,
          indexed,
          wait:
            indexed === last.current.indexed
              ? Math.min(last.current.wait * 2, 30_000)
              : 3000,
        };
      }
      return last.current.wait;
    },
  });
}
export function AIHealthResults({ rows }: { rows: AIHealth[] }) {
  useLanguage();
  return rows.length ? (
    <ul className={styles.healthList}>
      {rows.map((row) => (
        <li key={`${row.profile}/${row.capability}`}>
          {row.profile} ·{" "}
          {capabilities().find(([id]) => id === row.capability)?.[1]}:{" "}
          {t(row.ok ? "aisettings.health_ok" : "aisettings.health_unavailable")}
          {row.dimension
            ? ` · ${t("aisettings.dimensions", { count: row.dimension })}`
            : ""}
          {row.fix_hint && <p className="muted">{row.fix_hint}</p>}
        </li>
      ))}
    </ul>
  ) : null;
}
const allowances: () => Record<AIAllowanceAction, string> = () => ({
  labels: t("aisettings.auto_labelling"),
  ask: t("aisettings.ask"),
  chat: t("aisettings.other_ai_actions"),
  vision: t("aisettings.image_reading"),
  transcribe: t("aisettings.transcription"),
  embed: t("aisettings.search_indexing"),
});
/** A hosted account's month of AI: what is used, and what waits for the renewal. */
function AIAllowance({ quota }: { quota: AIQuota }) {
  useLanguage();
  const renews = new Date(quota.resets_at).toLocaleDateString(getLanguage(), {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  const paused = quota.actions.filter(
    // A limit of zero never renews: the plan does not include the action.
    (row) => row.limit !== null && row.limit > 0 && row.used >= row.limit,
  );
  return (
    <>
      <h2>{t("aisettings.monthly_allowance")}</h2>
      {paused.length > 0 && (
        <p role="status" className="notice">
          {t("aisettings.allowance_paused", {
            actions: paused.map((row) => allowances()[row.action]).join(", "),
            date: renews,
          })}
        </p>
      )}
      <dl className={styles.keyValues}>
        {quota.actions.map((row) => (
          <div key={row.action}>
            <dt>{allowances()[row.action]}</dt>
            <dd>
              {row.limit === null
                ? t("aisettings.used", { count: row.used })
                : row.limit === 0
                  ? t("aisettings.not_in_plan")
                  : t("aisettings.used_limit", {
                      count: row.used,
                      limit: row.limit,
                    })}
            </dd>
          </div>
        ))}
        {quota.resources?.map((row) => (
          <div key={row.resource}>
            <dt>
              {t(
                row.resource === "ask_daily"
                  ? "aisettings.ask_today"
                  : "aisettings.transcription_time",
              )}
            </dt>
            <dd>
              {row.limit === 0
                ? t("aisettings.not_in_plan")
                : row.resource === "ask_daily"
                  ? t("aisettings.used_until", {
                      count: row.used,
                      limit: row.limit,
                      time: new Date(row.resets_at).toLocaleTimeString(
                        getLanguage(),
                        { hour: "numeric", minute: "2-digit" },
                      ),
                    })
                  : t("aisettings.used_minutes", {
                      count: Math.ceil(row.used / 60),
                      limit: Math.floor(row.limit / 60),
                    })}
            </dd>
          </div>
        ))}
      </dl>
      <p className="muted">
        {t("aisettings.allowance_renews", { date: renews })}
      </p>
    </>
  );
}
/** The one way to turn AI on, said the same on every page that mentions it. */
export function AIOffHint() {
  useLanguage();
  return useHosted() ? (
    <>{t("aisettings.ask_whoever_runs_the_server_to_set_up")}</>
  ) : (
    <>{t("aisettings.environment_setup")}</>
  );
}
/** The counts change on every poll, so only the end of the work is announced. */
function IndexProgress({ indexing }: { indexing: VectorStatus }) {
  useLanguage();
  const client = useQueryClient();
  const working = indexing.routes.some((route) => route.indexed < route.total);
  const wasWorking = useRef(working);
  const [finished, setFinished] = useState(false);
  useEffect(() => {
    if (working) setFinished(false);
    else if (wasWorking.current) {
      setFinished(true);
      void client.invalidateQueries({ queryKey: ["ai-estimate"] });
    }
    wasWorking.current = working;
  }, [working, client]);
  return (
    <>
      {indexing.routes.map((route) => (
        <div key={route.profile} className={styles.indexStatus}>
          <p>
            {t("aisettings.index_progress", {
              provider: route.profile,
              indexed: route.indexed,
              total: route.total,
            })}
            {route.active_key &&
              route.active_key !== route.target_key &&
              t("aisettings.the_previous_index_is_retained_until_the_new")}
          </p>
          {route.indexed < route.total && (
            <progress
              aria-label={`${t("aisettings.embedding_index")} · ${route.profile}`}
              value={route.indexed}
              max={route.total}
            />
          )}
        </div>
      ))}
      <p role="status" className="sr-only">
        {working && !indexing.available
          ? t("aisettings.vector_index_unavailable")
          : finished && t("aisettings.index_finished")}
      </p>
    </>
  );
}
const ImageSettings = lazy(() =>
  import("./ImageGeneration").then((module) => ({
    default: module.ImageSettings,
  })),
);
export function AISettings() {
  const role = useWorkspaceRole();
  useLanguage();
  const query = useIndexingAI();
  const client = useQueryClient();
  const check = useMutation({
    mutationFn: api.checkAI,
    onSuccess: ({ health }) => {
      client.setQueryData<AIStatus>(["ai"], (previous) =>
        previous ? { ...previous, health } : previous,
      );
      for (const key of ["ai", "catalog", "manifest", "meta", "status"])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
  const reindex = useMutation({
    mutationFn: api.reindexAI,
    onSuccess: () => void client.invalidateQueries({ queryKey: ["ai"] }),
    onSettled: () =>
      void client.invalidateQueries({ queryKey: ["ai-estimate"] }),
  });
  const ai = query.data;
  return (
    <>
      <h1>{ai && !ai.profiles.length ? t("aisettings.ai_is_off") : "AI"}</h1>
      {query.isPending && (
        <p role="status">{t("aisettings.loading_ai_settings")}</p>
      )}
      {ai && !ai.profiles.length && (
        <p className="muted">
          {t("aisettings.everything_else_works")}
          <AIOffHint />
        </p>
      )}
      {ai && !!ai.profiles.length && (
        <>
          <p className="muted">
            {t("aisettings.providers_are_set_by_whoever_runs_the_server")}
          </p>
          {ai.quota && <AIAllowance quota={ai.quota} />}
          {ai.model_selection && (
            <AIModelSettings
              ai={ai}
              selection={ai.model_selection}
              onSaved={() => {
                check.reset();
                reindex.reset();
              }}
            />
          )}
          {ai.profiles.map((profile) => (
            <section key={profile.name} className={styles.connection}>
              <h2>{profile.name}</h2>
              <p>
                {profile.provider} · <code>{profile.base_url}</code>
              </p>
              <ul>
                {capabilities().map(
                  ([capability, title]) =>
                    profile[`${capability}_model`] && (
                      <li key={capability}>
                        {title}: {profile[`${capability}_model`]}
                        {profile.leaves_network?.[capability]
                          ? t("aisettings.leaves_this_network")
                          : t("aisettings.local_network")}
                      </li>
                    ),
                )}
              </ul>
            </section>
          ))}
          <h2>{t("aisettings.default_routes")}</h2>
          <dl className={styles.keyValues}>
            {capabilities().map(([capability, title]) => (
              <div key={capability}>
                <dt>{title}</dt>
                <dd>{ai.bindings[capability] ?? t("aisettings.off")}</dd>
              </div>
            ))}
          </dl>
          <p className="muted">
            {t(
              "aisettings.each_plugin_can_choose_a_different_configured_profile",
            )}
          </p>
          <button
            disabled={
              ai.can_manage === false ||
              check.isPending ||
              !Object.keys(ai.bindings).length
            }
            onClick={() => check.mutate()}
          >
            {check.isPending
              ? t("aisettings.checking_providers")
              : t("aisettings.check_providers")}
          </button>
          <p role="status" className="muted">
            {check.data &&
              t("aisettings.check_finished", {
                ok: check.data.health.filter((row) => row.ok).length,
                failed: check.data.health.filter((row) => !row.ok).length,
              })}
          </p>
          <AIHealthResults rows={check.data?.health ?? ai.health ?? []} />
          {check.data?.refresh_error && (
            <p role="alert" className="error">
              {t("aisettings.refresh_failed")}
            </p>
          )}
          {ai.indexing && (
            <>
              <h2>{t("aisettings.embedding_index")}</h2>
              <p>
                {!ai.indexing.available
                  ? t("aisettings.vector_index_unavailable")
                  : ai.indexing.enabled
                    ? t("aisettings.indexing_is_on")
                    : t("aisettings.indexing_is_paused")}{" "}
                {t("aisettings.chunks_count", { count: ai.indexing.chunks })}
              </p>
              <IndexProgress indexing={ai.indexing} />
              <AIUsageEstimate action="embed" />
              <button
                disabled={
                  reindex.isPending ||
                  ai.can_manage === false ||
                  !ai.indexing.available ||
                  !ai.indexing.enabled
                }
                onClick={() => reindex.mutate()}
              >
                {reindex.isPending
                  ? t("aisettings.queuing_index")
                  : t("aisettings.reindex_notes")}
              </button>
              {reindex.isSuccess && (
                <p role="status">{t("aisettings.index_work_queued")}</p>
              )}
            </>
          )}
        </>
      )}
      {role === "owner" &&
        ai?.can_manage !== false &&
        ai?.profiles.some((profile) => profile.provider === "openai") && (
          <Suspense fallback={null}>
            <ImageSettings />
          </Suspense>
        )}
      <ErrorLine error={query.error} onRetry={query.refetch} />
      <ErrorLine error={lastError(check, reindex)} />
      {ai && !!ai.profiles.length && (
        <Link href="/status">{t("aisettings.server_status")}</Link>
      )}
    </>
  );
}
export function AIRouting({ plugin }: { plugin: Plugin }) {
  useLanguage();
  const query = useAI(
    plugin.permissions.some((permission) => permission.startsWith("ai.")),
  );
  const client = useQueryClient();
  const [routes, setRoutes] = useState<Partial<Record<AICapability, string>>>(
    plugin.ai_route ?? {},
  );
  const [stored, setStored] = useState(routes);
  useEffect(() => {
    setRoutes(plugin.ai_route ?? {});
    setStored(plugin.ai_route ?? {});
  }, [plugin.ai_route]);
  const save = useMutation({
    mutationFn: (next: typeof routes) => api.saveAIRoute(plugin.id, next),
    onSuccess: (_, next) => {
      setStored(next);
      if (plugin.id === "ask")
        void client.resetQueries({ queryKey: ["ask-models"] });
      for (const key of ["catalog", "manifest", "ai", "plugin-panel", "search"])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
  const used = capabilities().filter(([capability]) =>
    plugin.permissions.includes(`ai.${capability}`),
  );
  if (!used.length)
    return (
      <p className="muted">{t("aisettings.this_plugin_does_not_use_ai")}</p>
    );
  if (!query.data)
    return query.isPending ? (
      <p>{t("aisettings.loading_ai_routes")}</p>
    ) : (
      <ErrorLine error={query.error} onRetry={query.refetch} />
    );
  const ai = query.data;
  const changed = used.some(
    ([capability]) => (routes[capability] ?? "") !== (stored[capability] ?? ""),
  );
  const stats = ai.stats?.filter((row) => row.plugin_id === plugin.id) ?? [];
  const calls = stats.reduce((total, row) => total + row.n, 0);
  const failures = stats
    .filter((row) =>
      ["invalid", "provider_error", "refused"].includes(row.outcome),
    )
    .reduce((total, row) => total + row.n, 0);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(routes);
      }}
    >
      {used.map(([capability, title]) => {
        const selected = routes[capability] || ai.bindings[capability];
        const profile = ai.profiles.find(
          (item) => item.name === selected && item[`${capability}_model`],
        );
        const missing = !!routes[capability] && !profile;
        return (
          <div className={styles.formField} key={capability}>
            <label htmlFor={`ai-route-${plugin.id}-${capability}`}>
              {t("aisettings.profile_label", { capability: title })}
            </label>
            <select
              className="field"
              id={`ai-route-${plugin.id}-${capability}`}
              value={routes[capability] ?? ""}
              disabled={save.isPending || ai.can_manage === false}
              onChange={(event) => {
                const value = event.target.value;
                setRoutes((previous) => {
                  const next = { ...previous };
                  if (value) next[capability] = value;
                  else delete next[capability];
                  return next;
                });
                save.reset();
              }}
            >
              <option value="">
                {t("aisettings.default_profile_choice", {
                  profile: ai.bindings[capability] ?? t("aisettings.off"),
                })}
              </option>
              {missing && (
                <option value={routes[capability]} disabled>
                  {t("aisettings.route_unavailable", {
                    profile: routes[capability]!,
                  })}
                </option>
              )}
              {ai.profiles
                .filter((item) => item[`${capability}_model`])
                .map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name} · {item[`${capability}_model`]}
                  </option>
                ))}
            </select>
            {missing && <small>{t("aisettings.route_unavailable_hint")}</small>}
            {profile && (
              <small>
                {profile.base_url}
                {profile.leaves_network?.[capability]
                  ? t("aisettings.leaves_this_network")
                  : t("aisettings.local_network")}
              </small>
            )}
          </div>
        );
      })}
      <button
        className="primary"
        disabled={!changed || save.isPending || ai.can_manage === false}
      >
        {save.isPending ? t("app.saving") : t("aisettings.save_ai_routes")}
      </button>
      {save.isSuccess && <p role="status">{t("aisettings.ai_routes_saved")}</p>}
      {ai.can_manage === false && (
        <p>{t("aisettings.only_a_space_owner_can_change_ai_routes")}</p>
      )}
      <p className={styles.facts}>
        {t("aisettings.calls", { calls, failures })}
      </p>
      {save.error && (
        <p role="alert" className="error">
          {save.error.message}
        </p>
      )}
    </form>
  );
}
