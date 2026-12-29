import { DueDecisionPreference } from "./DueDecisionPreference";
import { AutoLabelPreview } from "./AutoLabelPreview";
import { supportsCollections } from "./collectionsAccess";
import CommandResult from "./CommandResult";
import { isBundledPlugin, localizeCatalog } from "../lib/localizePlugins";
import { getLanguage, t, useLanguage } from "../lib/i18n";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { api } from "../lib/api";
import { fold } from "../lib/text";
import { safeError } from "../lib/errors";
import { useWorkspaceRole } from "../lib/query";
import { useToast } from "../components/core/Toast";
import type { Args, Plugin, AICapability } from "../lib/types";
import { SchemaForm } from "./SchemaForm";
import { Dialog } from "./Dialog";
import { PluginCommands, type CommandOrigin } from "./Slots";
import styles from "./Feature.module.css";
import { AIRouting, AIOffHint } from "./AISettings";
import {
  formatBytes,
  formatWhen,
  humanize,
  plural,
  willSentence,
} from "./format";
import { ErrorLine, PageTitle } from "./SettingsParts";
import { localizePluginSchema, pluginDiagnostic } from "./pluginDiagnostics";
function permissions(plugin: Plugin) {
  const fallback = (permission: string) =>
    ({
      "notes.read": t("settingsplugins.reads_your_notes"),
      "notes.create": t("settingsplugins.creates_notes"),
      "notes.review": t("settingsplugins.reviews_note_changes"),
      "notes.update_own": t("settingsplugins.updates_its_own_unedited_notes"),
      suggest: t("settingsplugins.proposes_edits_for_your_review"),
      annotate: t("settingsplugins.adds_information_about_notes"),
      "search.text": t("settingsplugins.adds_searchable_text"),
      schedule: t("settingsplugins.runs_scheduled_jobs"),
      routes: t("settingsplugins.provides_commands"),
      mcp: t("settingsplugins.adds_tools_for_agents"),
      "net.fetch": t("settingsplugins.fetches_public_web_pages"),
      "attachments.read": t("settingsplugins.reads_attachments"),
      "attachments.write": t("settingsplugins.adds_attachments"),
      mic: t("pluginui.microphone"),
    })[permission] ?? permission;
  if (!isBundledPlugin(plugin))
    return plugin.permission_sentences ?? plugin.permissions.map(fallback);
  if (getLanguage() === "en" && plugin.permission_sentences) {
    return plugin.permission_sentences.map((sentence, index) =>
      plugin.permissions[index] === "notes.review"
        ? fallback("notes.review")
        : sentence,
    );
  }
  const items = plugin.permissions.map((permission) => {
    if (permission.startsWith("net.out:")) {
      const destinations = (plugin.network_destinations ?? [])
        .filter(Boolean)
        .join(", ");
      return destinations
        ? t("pluginui.connects_to", { destinations })
        : t("pluginui.configured_host");
    }
    const capability = permission.slice(3) as AICapability;
    const names = permission.startsWith("ai.") && capabilityNames()[capability];
    if (!names) return fallback(permission);
    const route = plugin.ai_destinations?.[capability];
    return route
      ? t("settingsplugins.destination", {
          capability: names[0],
          model: route.model,
          host: route.host ?? route.profile,
          network: t(
            route.leaves_network
              ? "settingsplugins.outside_your_network"
              : "settingsplugins.on_your_network",
          ),
        })
      : t(`settingsplugins.missing_model.${capability}`, {
          capability: names[0],
        });
  });
  if (plugin.permissions.some((permission) => /^(ai|net)\./.test(permission)))
    items.push(t("pluginui.private_excluded"));
  return items;
}
function pluginOrigin(plugin: Plugin) {
  return plugin.origin === "bundled"
    ? t("settingsplugins.built_in")
    : plugin.origin === "operator"
      ? t("settingsplugins.operator_installed")
      : t("settingsplugins.origin_unknown");
}
export function pluginCanEnable(plugin: Plugin) {
  return (
    plugin.state !== "removed" &&
    !plugin.availability_reason &&
    (plugin.can_enable === undefined || plugin.can_enable === true)
  );
}
function canReviewPinned(plugin: Plugin) {
  return (
    !!plugin.pinned_by_env &&
    plugin.switch === "off" &&
    plugin.state !== "removed" &&
    plugin.can_review_pinned === true
  );
}
function canConfirmPlugin(plugin: Plugin) {
  return (
    canReviewPinned(plugin) ||
    (!plugin.pinned_by_env && pluginCanEnable(plugin))
  );
}
function pluginPermissionsMatch(approved: Plugin, current: Plugin) {
  return (
    approved.permissions.length === current.permissions.length &&
    approved.permissions.every((permission) =>
      current.permissions.includes(permission),
    )
  );
}
function pluginRetainsGrants(approved: Plugin, current: Plugin) {
  // Legacy catalogs omitted grants; current catalogs must retain every prior approval.
  return (
    current.granted === undefined ||
    (Array.isArray(current.granted) &&
      approved.permissions.every((permission) =>
        current.granted?.includes(permission),
      ))
  );
}
function pluginCountKnown(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function pluginCanDelete(plugin: Plugin) {
  return (
    plugin.can_delete_data === true ||
    (plugin.state !== "removed" && plugin.can_delete_data === undefined)
  );
}
export const capabilityNames: () => Record<
  AICapability,
  [title: string, model: string]
> = () => ({
  chat: [t("aisettings.chat"), t("settingsplugins.a_chat_model")],
  embed: [t("aisettings.embeddings"), t("settingsplugins.an_embedding_model")],
  transcribe: [
    t("aisettings.transcription"),
    t("settingsplugins.a_transcription_model"),
  ],
  vision: [t("aisettings.vision"), t("settingsplugins.a_vision_model")],
});
function aiCapabilities(plugin: Plugin) {
  return plugin.permissions
    .filter((p) => p.startsWith("ai."))
    .map((p) => p.slice(3) as AICapability)
    .filter((capability) => capability in capabilityNames());
}
/** AI is off when every AI plugin's catalog row names no model at all. */
function aiIsOff(plugins: Plugin[]) {
  const users = plugins.filter(
    (p) => p.state !== "removed" && aiCapabilities(p).length,
  );
  return (
    users.length > 0 &&
    users.every(
      (p) =>
        p.ai_destinations !== undefined &&
        !Object.keys(p.ai_destinations).length,
    )
  );
}
function pluginFacts(plugin: Plugin) {
  if (plugin.state === "removed")
    return t("settingsplugins.plugin_code_is_no_longer_installed");
  if (plugin.availability_reason)
    return pluginDiagnostic(plugin, plugin.availability_reason);
  const ai = aiCapabilities(plugin);
  if (ai.length) {
    const missing = ai.filter((c) => !plugin.ai_destinations?.[c]);
    // With no model for any capability, one short requirement replaces a line per capability.
    if (missing.length === ai.length)
      return t("settingsplugins.needs_value1", {
        value1: missing
          .map((c) => capabilityNames()[c][1])
          .join(t("format.and")),
      });
    return ai
      .map((capability) => {
        const [title, model] = capabilityNames()[capability];
        const destination = plugin.ai_destinations?.[capability];
        return destination
          ? t("settingsplugins.destination", {
              capability: title,
              model: destination.model,
              host: destination.host ?? destination.profile,
              network: destination.leaves_network
                ? t("settingsplugins.outside_your_network")
                : t("settingsplugins.on_your_network"),
            })
          : t(`settingsplugins.missing_model.${capability}`, {
              capability: title,
            });
      })
      .join("; ");
  }
  const destinations = (plugin.network_destinations ?? []).filter(
    (value): value is string => typeof value === "string" && !!value.trim(),
  );
  return destinations.length
    ? t("settingsplugins.connects_to_value1_never_reads_private_notes", {
        value1: destinations.join(", "),
      })
    : plugin.permissions.some((p) => p.startsWith("net.out:"))
      ? t(
          "settingsplugins.connects_to_the_configured_server_never_reads_private",
        )
      : plugin.permissions.includes("net.fetch")
        ? t(
            "settingsplugins.fetches_public_web_pages_never_reads_private_notes",
          )
        : plugin.kind === "device"
          ? t("settingsplugins.stays_on_the_phone")
          : t("settingsplugins.stays_on_your_server");
}
function destinationDisclosure(plugin: Plugin) {
  if (plugin.id === "webhooks" && plugin.origin === "bundled") {
    const hosts = (plugin.network_destinations ?? []).filter(
      (value) => !!value?.trim(),
    );
    return hosts.length
      ? t("quiet.webhook_destinations", { destinations: hosts.join(", ") })
      : t("quiet.webhook_no_destinations");
  }
  if (plugin.id === "link-enrichment" && plugin.origin === "bundled")
    return t("quiet.link_destinations");
  return null;
}
function pluginNeedsReview(plugin: Plugin) {
  return (
    plugin.review_required !== false ||
    Object.values(plugin.ai_destinations ?? {}).some(
      (route) => route.leaves_network,
    )
  );
}
function pluginLocations(plugin: Plugin) {
  if (supportsCollections(plugin))
    return [{ title: plugin.name, href: "/collections" }];
  if (isBundledPlugin(plugin)) {
    if (plugin.id === "thinking-desk")
      return [{ title: plugin.name, href: "/thinking-desk" }];
    if (plugin.id === "ask") return [{ title: t("app.all_notes") }];
    if (plugin.id === "library-stats") return [{ title: t("app.navigation") }];
  }
  const contributions = plugin.contributes ?? {};
  const commands =
    contributions.commands?.flatMap((command) =>
      plugin.id === "label-gardener" &&
      isBundledPlugin(plugin) &&
      command.id === "review-now"
        ? []
        : (command.where ?? command.surfaces ?? []),
    ) ?? [];
  return [
    ...(contributions.views ?? []).map((view) => ({
      title: view.title,
      href: `/v/${encodeURIComponent(plugin.id)}/${encodeURIComponent(view.id)}`,
    })),
    commands.includes("palette")
      ? { title: t("app.search_and_commands") }
      : null,
    commands.includes("slash")
      ? { title: t("plugins.in_composer_commands") }
      : null,
    commands.includes("note-actions")
      ? { title: t("plugins.in_note_tools") }
      : null,
    contributions.panel ? { title: t("plugins.on_the_note") } : null,
    contributions.meta ? { title: t("plugins.in_note_details") } : null,
    contributions.slip ? { title: t("app.all_notes"), href: "/" } : null,
    contributions.search_source
      ? { title: t("plugins.in_search_results") }
      : null,
    plugin.permissions.includes("suggest")
      ? { title: t("review.review"), href: "/review" }
      : null,
    plugin.id === "markdown-import"
      ? { title: t("markdownimport.import_markdown"), href: "/settings/data" }
      : null,
    plugin.kind === "device" ? { title: t("plugins.on_android") } : null,
    plugin.creates === "external"
      ? { title: t("app.all_notes"), href: "/" }
      : null,
    plugin.id === "webhooks"
      ? { title: t("plugins.at_webhook_destinations") }
      : null,
  ].filter((location) => location !== null);
}
export function usePluginActions() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      plugin,
      on,
      intent,
    }: {
      plugin: Plugin;
      on: boolean;
      intent?: "undo";
    }) => {
      const current = client
        .getQueryData<{ plugins: Plugin[] }>(["catalog"])
        ?.plugins.find((item) => item.id === plugin.id);
      if (
        !current ||
        current.state === "removed" ||
        (!on && current.pinned_by_env) ||
        (on &&
          (!canConfirmPlugin(current) ||
            !pluginPermissionsMatch(plugin, current) ||
            current.review_token !== plugin.review_token ||
            (intent === "undo" && !pluginRetainsGrants(plugin, current))))
      )
        throw new Error(
          t(
            "settingsplugins.that_plugin_switch_is_unavailable_review_its_current",
          ),
        );
      if (!on) return api.disablePlugin(current.id);
      return plugin.review_token === undefined
        ? api.enablePlugin(current.id, plugin.permissions)
        : api.enablePlugin(current.id, plugin.permissions, plugin.review_token);
    },
    onError: (error) => {
      if (
        ["permissions_changed", "plugin_review_changed"].includes(
          safeError(error).code,
        )
      )
        void client.invalidateQueries({ queryKey: ["catalog"] });
    },
    onSuccess: () => {
      for (const key of [
        "catalog",
        "manifest",
        "settings",
        "notes",
        "note",
        "suggestions",
        "slip",
      ])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
}
export function PermissionDialog({
  plugin,
  onClose,
  onEnable,
  busy,
  error,
  opener,
}: {
  plugin: Plugin;
  onClose: () => void;
  onEnable: () => void;
  busy: boolean;
  error: Error | null;
  opener: HTMLElement | null;
}) {
  useLanguage();
  return (
    <Dialog
      title={t("settingsplugins.turn_on_value1", { value1: plugin.name })}
      opener={opener}
      onClose={onClose}
      footer={
        <>
          <button disabled={busy} onClick={onClose}>
            {t("profilepanel.cancel")}
          </button>
          <button className="primary" disabled={busy} onClick={onEnable}>
            {busy
              ? t("settingsplugins.turning_on")
              : t("settingsplugins.turn_on")}
          </button>
        </>
      }
    >
      <p>{plugin.description}</p>
      <h3>
        {t(
          getLanguage() === "en"
            ? "settingsplugins.it_will"
            : "collaboration.access",
        )}
      </h3>
      <ul>
        {permissions(plugin).map((p, i) => (
          <li key={i}>{willSentence(p)}</li>
        ))}
      </ul>
      <h3>{t("settingsplugins.where_text_goes")}</h3>
      <p className="muted">{pluginFacts(plugin)}</p>
      {destinationDisclosure(plugin) && <p>{destinationDisclosure(plugin)}</p>}
      <h3>{t("settingsplugins.where_it_shows_up")}</h3>
      <p className="muted">
        {pluginLocations(plugin)
          .map(({ title }) => title)
          .join(" · ") || t("settingsplugins.settings_only")}
      </p>
      <ErrorLine error={error} />
    </Dialog>
  );
}
/** The chat and embedding models most plugins use, from the catalog's routes. */
function aiSummary(plugins: Plugin[]) {
  const seen = new Map<AICapability, { model: string; host: string }>();
  for (const p of plugins)
    for (const [capability, destination] of Object.entries(
      p.ai_destinations ?? {},
    ) as [AICapability, NonNullable<Plugin["ai_destinations"]>[AICapability]][])
      if (destination && !p.ai_route?.[capability] && !seen.has(capability))
        seen.set(capability, {
          model: destination.model,
          host: destination.host ?? destination.profile,
        });
  const parts = (["chat", "embed"] as const).flatMap((capability) => {
    const route = seen.get(capability);
    return route
      ? [
          {
            ...route,
            title:
              capability === "chat"
                ? t("aisettings.chat")
                : t("settingsplugins.embed"),
          },
        ]
      : [];
  });
  if (!parts.length) return null;
  const hosts = new Set(parts.map((part) => part.host));
  return hosts.size === 1
    ? t("settingsplugins.models_at_host", {
        model: parts.map((part) => `${part.title} ${part.model}`).join(" · "),
        host: parts[0].host,
      })
    : parts
        .map((part) =>
          t("settingsplugins.models_at_host", {
            model: `${part.title} ${part.model}`,
            host: part.host,
          }),
        )
        .join(" · ");
}
/** Switching off asks nothing; one toast offers Undo for a few seconds (03 §6.4). */
function useSwitchOff(review: (plugin: Plugin) => void) {
  const action = usePluginActions();
  const toast = useToast();
  const report = (error: Error) => toast.show({ message: error.message });
  const switchOn = (plugin: Plugin, complete: () => void) => {
    action.reset();
    if (pluginNeedsReview(plugin)) {
      review(plugin);
      return;
    }
    action.mutate(
      { plugin, on: true },
      {
        onSuccess: complete,
        onError: (error) => {
          if (
            ["permissions_changed", "plugin_review_changed"].includes(
              safeError(error).code,
            )
          )
            review(plugin);
          else report(error);
        },
      },
    );
  };
  const switchOff = (plugin: Plugin) =>
    action.mutate(
      { plugin, on: false },
      {
        onError: report,
        onSuccess: (receipt) => {
          if (receipt.switch !== "off" || receipt.state === "removed") return;
          // Undo re-checks the current catalog, so it never grants a changed permission set.
          toast.show({
            message: t("settingsplugins.value1_is_off", {
              value1: plugin.name,
            }),
            actionLabel: t("settingsplugins.undo"),
            onAction: () => {
              if (
                plugin.review_required === true ||
                (plugin.review_token && pluginNeedsReview(plugin))
              ) {
                action.reset();
                review(plugin);
              } else {
                action.mutate(
                  { plugin, on: true, intent: "undo" },
                  { onError: report },
                );
              }
            },
          });
        },
      },
    );
  return [action, switchOff, switchOn] as const;
}
export function PluginManager() {
  useLanguage();
  const query = useQuery({
    queryKey: ["catalog"],
    queryFn: api.catalog,
    select: (data) => localizeCatalog(data),
  });
  const owner = useWorkspaceRole() === "owner";
  const [, navigate] = useLocation();
  // The filters live in the address, so coming back from a plugin finds the same list.
  const address = useSearch();
  const applied = new URLSearchParams(address);
  const filter = applied.get("q") ?? "";
  const words = fold(filter.trim()).split(/\s+/);
  const state = applied.get("state") ?? "all";
  const category = applied.get("category") ?? "";
  const scope = applied.get("scope") ?? "";
  const alphabetical = applied.get("sort") === "name";
  const narrow = (changes: Record<string, string>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(changes))
      if (value) next.set(key, value);
      else next.delete(key);
    navigate("/settings/plugins" + (next.size ? "?" + next : ""), {
      replace: true,
      state: history.state,
    });
  };
  const narrowed = Boolean(
    category || scope || state !== "all" || filter.trim(),
  );
  const reset = () => narrow({ q: "", state: "", category: "", scope: "" });
  const categories = [
    "capture",
    "organize",
    "recall",
    "develop",
    "agents",
    "data",
  ];
  const groupOf = (p: Plugin) =>
    p.category === "look" ? "data" : (p.category ?? "data");
  const [enable, setEnable] = useState<Plugin | null>(null);
  const opener = useRef<HTMLElement>(null);
  const [action, switchOff, switchOn] = useSwitchOff(setEnable);
  const plugins =
    query.data?.plugins.filter(
      (p) => p.category !== "look" || p.state === "removed",
    ) ?? [];
  const filtered = plugins.filter((p) => {
    if (category && category !== groupOf(p)) return false;
    if (scope === "device" && p.kind !== "device") return false;
    if (scope === "operator" && p.origin !== "operator") return false;
    if (
      (scope === "ai" || scope === "net") &&
      !p.permissions?.some((value) => value.startsWith(scope + "."))
    )
      return false;
    if (!filter.trim()) return true;
    const text = fold(
      [
        p.id,
        p.name,
        p.description,
        t(`category.${groupOf(p)}`),
        ...(p.permissions ?? []),
      ].join(" "),
    );
    return words.every((word) => text.includes(word));
  });
  const on = (p: Plugin) => p.switch === "on" && p.state !== "removed";
  const needsAttention = (p: Plugin) =>
    p.state === "waiting" || p.state === "failed";
  const results = filtered.filter(
    (p) =>
      state === "all" ||
      (state === "attention" ? needsAttention(p) : on(p) === (state === "on")),
  );
  if (alphabetical)
    results.sort((a, b) => a.name.localeCompare(b.name, getLanguage()));
  const pendingEnable = plugins.find((p) => p.id === enable?.id);
  const canConfirmEnable = pendingEnable && canConfirmPlugin(pendingEnable);
  const enabled = filtered.filter(on).length;
  const aiOff = aiIsOff(plugins);
  const summary = aiOff ? null : aiSummary(plugins);
  return (
    <>
      <h1>{t("settings.plugins")}</h1>
      <p className="muted">
        {t(
          "settingsplugins.everything_beyond_notes_labels_and_search_switch_one",
        )}
      </p>
      {!owner && <p>{t("settings.owner_manages")}</p>}
      {aiOff ? (
        <p className="notice">
          {t("settingsplugins.ai_is_off_so_plugins_that_need_a")}{" "}
          <Link href="/settings/ai">{t("settingsplugins.ai_settings")}</Link>
        </p>
      ) : (
        summary && (
          <p className={styles.facts}>
            {summary} ·{" "}
            <Link href="/settings/ai">{t("settingsplugins.ai_settings")}</Link>
          </p>
        )
      )}
      <label className={styles.formField}>
        {t("settingsplugins.find")}
        <input
          type="search"
          className="field"
          value={filter}
          onChange={(e) => narrow({ q: e.currentTarget.value })}
        />
      </label>
      <div className={styles.segments}>
        <button
          aria-pressed={state === "all"}
          onClick={() => narrow({ state: "" })}
        >
          {t("settingsplugins.all")}
          {filtered.length}
        </button>
        <button
          aria-pressed={state === "on"}
          onClick={() => narrow({ state: "on" })}
        >
          {t("settingsplugins.on")}
          {enabled}
        </button>
        <button
          aria-pressed={state === "off"}
          onClick={() => narrow({ state: "off" })}
        >
          {t("uxsettings.off")} {filtered.length - enabled}
        </button>
        {(state === "attention" || filtered.some(needsAttention)) && (
          <button
            aria-pressed={state === "attention"}
            onClick={() => narrow({ state: "attention" })}
          >
            {t("uxsettings.attention")} {filtered.filter(needsAttention).length}
          </button>
        )}
      </div>
      <details className={styles.formDetails}>
        <summary>
          {t("uxsettings.filters")}
          {(category || scope || alphabetical) && " •"}
        </summary>
        <label className={styles.formField}>
          {t("uxsettings.category")}
          <select
            className="field"
            value={category}
            onChange={(e) => narrow({ category: e.target.value })}
          >
            <option value="">{t("uxsettings.all")}</option>
            {categories.map((group) => (
              <option key={group} value={group}>
                {t(`category.${group}`)}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.formField}>
          {t("uxsettings.scope")}
          <select
            className="field"
            value={scope}
            onChange={(e) => narrow({ scope: e.target.value })}
          >
            <option value="">{t("uxsettings.all")}</option>
            <option value="device">Android</option>
            <option value="ai">{t("settings.ai")}</option>
            <option value="net">{t("uxsettings.network")}</option>
            <option value="operator">{t("uxsettings.operator")}</option>
          </select>
        </label>
        <label className={styles.row}>
          <input
            type="checkbox"
            checked={alphabetical}
            onChange={(e) => narrow({ sort: e.target.checked ? "name" : "" })}
          />
          {t("uxsettings.alpha")}
        </label>
      </details>
      {query.isPending && <p>{t("settingsplugins.loading_plugins")}</p>}
      {query.data && narrowed && (
        <div className={styles.between}>
          <span role="status">
            {results.length
              ? t("uxsettings.results") + " · " + results.length
              : t("settingsplugins.no_match")}
          </span>
          <button onClick={reset}>{t("uxsettings.reset")}</button>
        </div>
      )}
      {categories.map((category) => {
        const items = results.filter((p) => groupOf(p) === category);
        if (!items.length) return null;
        return (
          <section key={category}>
            <h2 className="overline">
              {t("settingsplugins.category_count", {
                category: t(`category.${category}`),
                enabled: items.filter(on).length,
                total: items.length,
              })}
            </h2>
            <ul className={styles.list}>
              {items.map((p) => {
                const unavailable = p.switch !== "on" && !pluginCanEnable(p);
                const hasSettings =
                  p.state !== "removed" &&
                  (p.has_settings ||
                    Object.keys(p.settings ?? {}).length > 0 ||
                    Object.keys(p.secrets ?? {}).length > 0 ||
                    (isBundledPlugin(p) && p.id === "translate"));
                return (
                  <li
                    className={`${styles.plugin} ${styles.rowLink} ${unavailable ? styles.pluginUnavailable : ""}`}
                    key={p.id}
                  >
                    <div className={styles.between}>
                      <div>
                        <strong>
                          <Link
                            href={`/settings/plugins/${encodeURIComponent(p.id)}${address && "?" + address}`}
                          >
                            {p.name}
                            {hasSettings && (
                              <small className={styles.facts}>
                                {" "}
                                · {t("settingsplugins.settings")}
                              </small>
                            )}
                          </Link>
                        </strong>
                        {p.kind === "device" && (
                          <small className={styles.facts}>
                            {" "}
                            {t("settingsplugins.android")}
                          </small>
                        )}
                        <p>{p.description}</p>
                        <div className={styles.facts}>
                          <span>
                            {p.origin === "bundled"
                              ? pluginFacts(p)
                              : `${pluginOrigin(p)} · ${pluginFacts(p)}`}
                          </span>
                          {p.state === "waiting" && !aiOff && (
                            <>
                              {" · "}
                              <Link href="/settings/ai">
                                {t("settingsplugins.ai_settings")}
                              </Link>
                            </>
                          )}
                          {p.state === "failed" && (
                            <>
                              {t("settingsplugins.paused_after_failed_runs")}
                              <Link href="/status">
                                {t("settingsplugins.details")}
                              </Link>
                            </>
                          )}
                        </div>
                      </div>
                      <div className={styles.actions}>
                        {p.pinned_by_env ? (
                          <div className={styles.pinnedActions}>
                            <span className={styles.facts}>
                              {t("settingsplugins.set_in_the_environment")}{" "}
                              {p.switch === "on"
                                ? t("settingsplugins.on_3")
                                : t("aisettings.off")}
                            </span>
                            {owner && canReviewPinned(p) && (
                              <button
                                disabled={action.isPending}
                                aria-label={t("quiet.review_plugin", {
                                  plugin: p.name,
                                })}
                                onClick={(e) => {
                                  opener.current = e.currentTarget;
                                  action.reset();
                                  setEnable(p);
                                }}
                              >
                                {t("quiet.review_plugin", { plugin: p.name })}
                              </button>
                            )}
                          </div>
                        ) : p.state === "removed" ? (
                          <span className={styles.facts}>
                            {t("settingsplugins.removed_off")}
                          </span>
                        ) : !owner ? (
                          <PluginSwitchState plugin={p} />
                        ) : (
                          <input
                            type="checkbox"
                            role="switch"
                            aria-label={t("settingsplugins.enable_value1", {
                              value1: p.name,
                            })}
                            className={styles.switch}
                            checked={p.switch === "on"}
                            disabled={
                              action.isPending ||
                              (p.switch !== "on" && !pluginCanEnable(p))
                            }
                            onChange={(e) => {
                              if (e.target.checked) {
                                opener.current = e.currentTarget;
                                switchOn(p, () => setEnable(null));
                              } else switchOff(p);
                            }}
                          />
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      <ErrorLine error={query.error} onRetry={query.refetch} />
      {canConfirmEnable && pendingEnable && (
        <PermissionDialog
          plugin={pendingEnable}
          opener={opener.current}
          onClose={() => setEnable(null)}
          busy={action.isPending}
          error={action.error}
          onEnable={() =>
            action.mutate(
              { plugin: pendingEnable, on: true },
              { onSuccess: () => setEnable(null) },
            )
          }
        />
      )}
      {owner && <PluginArrangement />}
    </>
  );
}
/** What members of a shared space see where the owner has a switch. */
function PluginSwitchState({ plugin }: { plugin: Plugin }) {
  return (
    <span className={styles.facts}>
      {plugin.switch === "on" ? t("settingsplugins.on_3") : t("aisettings.off")}
    </span>
  );
}
/** Plugins whose order or visibility matters: on, and filling a shared slot. */
function arrangeable(plugin: Plugin) {
  const c = plugin.contributes ?? {};
  return (
    plugin.state === "enabled" &&
    !!(
      c.panel ||
      c.meta ||
      c.views?.length ||
      c.mcp_tools?.length ||
      plugin.permissions.includes("suggest")
    )
  );
}
function PluginArrangement() {
  useLanguage();
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: api.catalog,
    select: (data) => localizeCatalog(data),
  });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: api.saveSettings,
    onSuccess: (data) => {
      // Lists are sent whole: the next change must start from the one just saved.
      client.setQueryData(["settings"], data);
      void client.invalidateQueries({ queryKey: ["catalog"] });
      void client.invalidateQueries({ queryKey: ["manifest"] });
    },
  });
  const order = settings.data?.plugin_order ?? [];
  const shown = order.flatMap((id) => {
    const plugin = catalog.data?.plugins.find((p) => p.id === id);
    return plugin && arrangeable(plugin) ? [plugin] : [];
  });
  // Moving swaps with the neighbour on screen; hidden plugins keep their places.
  const move = (id: string, direction: number) => {
    const index = shown.findIndex((p) => p.id === id);
    const other = shown[index + direction]?.id;
    if (index < 0 || !other) return;
    const next = [...order];
    const [a, b] = [next.indexOf(id), next.indexOf(other)];
    [next[a], next[b]] = [next[b], next[a]];
    save.mutate({ plugin_order: next });
  };
  const toggle = (key: "hidden_views" | "hidden_mcp_tools", id: string) => {
    const values = settings.data?.[key] ?? [];
    save.mutate({
      [key]: values.includes(id)
        ? values.filter((v) => v !== id)
        : [...values, id],
    });
  };
  if (shown.length < 1) return null;
  return (
    <details className={styles.arrange}>
      <summary>{t("settingsplugins.arrange")}</summary>
      <p className="muted">
        {t(
          "settingsplugins.your_order_chooses_the_note_panel_suggestion_order",
        )}
      </p>
      {shown.map((p, index) => (
        <div className={styles.plugin} key={p.id}>
          <div className={styles.between}>
            <span>{p.name}</span>
            <div className={styles.actions}>
              <button
                aria-label={t("settingsplugins.move_value1_up", {
                  value1: p.name,
                })}
                disabled={save.isPending || index === 0}
                onClick={() => move(p.id, -1)}
              >
                ↑
              </button>
              <button
                aria-label={t("settingsplugins.move_value1_down", {
                  value1: p.name,
                })}
                disabled={save.isPending || index === shown.length - 1}
                onClick={() => move(p.id, 1)}
              >
                ↓
              </button>
            </div>
          </div>
          {p.contributes?.views?.map((v) => (
            <label key={v.id} className={styles.row}>
              <input
                type="checkbox"
                checked={
                  !settings.data?.hidden_views.includes(`${p.id}/${v.id}`)
                }
                disabled={save.isPending}
                onChange={() => toggle("hidden_views", `${p.id}/${v.id}`)}
              />
              {t("settingsplugins.show_view", { view: v.title })}
            </label>
          ))}
          {p.contributes?.mcp_tools?.map((tool) => (
            <label key={tool.name} className={styles.row}>
              <input
                type="checkbox"
                checked={
                  !settings.data?.hidden_mcp_tools.includes(
                    `${p.id}_${tool.name}`,
                  )
                }
                disabled={save.isPending}
                onChange={() =>
                  toggle("hidden_mcp_tools", `${p.id}_${tool.name}`)
                }
              />
              {t("settingsplugins.expose")}{" "}
              <code>
                {p.id}_{tool.name}
              </code>{" "}
              {t("settingsplugins.to_agents")}
            </label>
          ))}
        </div>
      ))}
      <ErrorLine error={save.error} />
    </details>
  );
}
export function PluginPage({ id }: { id: string }) {
  useLanguage();
  const address = useSearch();
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: api.catalog,
    select: (data) => localizeCatalog(data),
  });
  const owner = useWorkspaceRole() === "owner";
  const plugin = catalog.data?.plugins.find((p) => p.id === id);
  const removed = plugin?.state === "removed";
  const bundled = plugin && isBundledPlugin(plugin);
  const gardener = bundled && id === "label-gardener";
  const languageSettings =
    bundled &&
    plugin.state === "enabled" &&
    id === "translate" &&
    plugin.contributes?.commands?.some(
      (command) => command.id === "language-settings",
    );
  const settingsCommand = gardener
    ? "review-now"
    : languageSettings
      ? "language-settings"
      : undefined;
  const locations = plugin ? pluginLocations(plugin) : [];
  const canRun =
    (!plugin || !supportsCollections(plugin)) &&
    !(bundled && ["thinking-desk", "ask", "library-stats"].includes(id)) &&
    plugin?.contributes?.commands?.some((command) =>
      (command.where ?? command.surfaces ?? []).includes("palette"),
    );
  const query = useQuery({
    queryKey: ["plugin-settings", id],
    queryFn: () => api.pluginSettings(id),
    enabled: !!plugin && !removed,
  });
  const client = useQueryClient();
  const [enable, setEnable] = useState(false);
  const [remove, setRemove] = useState(false);
  const enabler = useRef<HTMLInputElement>(null);
  const pinnedReviewer = useRef<HTMLButtonElement>(null);
  const remover = useRef<HTMLButtonElement>(null);
  const [result, setResult] = useState<unknown>(null);
  const [commandOrigin, setCommandOrigin] = useState<CommandOrigin>();
  const [deviceValues, setDeviceValues] = useState<Args>(() => {
    try {
      return JSON.parse(
        localStorage.getItem(`spunto-plugin-device-${id}`) ?? "{}",
      ) as Args;
    } catch {
      return {};
    }
  });
  const [action, switchOff, switchOn] = useSwitchOff(() => setEnable(true));
  const save = useMutation({
    mutationFn: (values: Args) => {
      const current = client
        .getQueryData<{ plugins: Plugin[] }>(["catalog"])
        ?.plugins.find((item) => item.id === id);
      if (!current || current.state === "removed")
        throw new Error(t("settingsplugins.plugin_settings_are_unavailable"));
      return api.savePluginSettings(id, values);
    },
    onSuccess: (_, values) => {
      // The form measures later edits against what was saved, also before the refetch.
      client.setQueryData<Awaited<ReturnType<typeof api.pluginSettings>>>(
        ["plugin-settings", id],
        (prior) =>
          prior && { ...prior, values: { ...prior.values, ...values } },
      );
      void client.invalidateQueries({ queryKey: ["plugin-settings", id] });
      void client.invalidateQueries({ queryKey: ["catalog"] });
    },
  });
  const deletion = useMutation({
    mutationFn: () => {
      const current = client
        .getQueryData<{ plugins: Plugin[] }>(["catalog"])
        ?.plugins.find((item) => item.id === id);
      if (
        !current ||
        !pluginCanDelete(current) ||
        !pluginCountKnown(current.data_count)
      )
        throw new Error(
          t("settingsplugins.plugin_data_cleanup_is_unavailable"),
        );
      return api.deletePluginData(id);
    },
    onSuccess: () => {
      setRemove(false);
      void client.invalidateQueries({ queryKey: ["catalog"] });
      void client.invalidateQueries({ queryKey: ["notes"] });
    },
  });
  const page = (
    <PageTitle
      page={t("settings.settings_value1", {
        value1: plugin?.name ?? t("settings.plugins"),
      })}
    />
  );
  const back = (
    <Link
      href={"/settings/plugins" + (address && "?" + address)}
      className={styles.back}
    >
      {t("settingsplugins.plugins")}
    </Link>
  );
  if (catalog.isPending || (!!plugin && !removed && query.isPending))
    return (
      <>
        {page}
        <p>{t("settingsplugins.loading_plugin_settings")}</p>
      </>
    );
  if (!plugin)
    return (
      <>
        {page}
        {back}
        <h1>{t("settingsplugins.plugin_unavailable")}</h1>
        <ErrorLine error={catalog.error} />
      </>
    );
  const data = plugin;
  const recordCount = pluginCountKnown(plugin.data_count)
    ? plugin.data_count
    : undefined;
  const canDelete = owner && pluginCanDelete(plugin);
  const usesAI = aiCapabilities(plugin).length > 0;
  const aiOff = aiIsOff([plugin]);
  const saveValues = (values: Args) => {
    const device: Args = {},
      server: Args = {};
    for (const [key, value] of Object.entries(values)) {
      if (
        (query.data?.schema.properties?.[key] as Record<string, unknown>)?.[
          "x-scope"
        ] === "device"
      )
        device[key] = value;
      else server[key] = value;
    }
    const key = `spunto-plugin-device-${id}`;
    try {
      if (Object.keys(device).length)
        localStorage.setItem(key, JSON.stringify(device));
      else localStorage.removeItem(key);
    } catch {
      // The other settings are still saved when browser storage is unavailable.
    }
    setDeviceValues(device);
    save.mutate(server);
  };
  return (
    <>
      {page}
      {back}
      <div className={styles.between}>
        <h1>{plugin.name}</h1>
        {plugin.pinned_by_env ? (
          <div className={styles.row}>
            <span className={styles.facts}>
              {t("schemaform.set_in_the_environment")}
              {plugin.switch === "on"
                ? t("settingsplugins.on_3")
                : t("aisettings.off")}
            </span>
            {owner && canReviewPinned(plugin) && (
              <button
                ref={pinnedReviewer}
                disabled={action.isPending}
                onClick={() => {
                  action.reset();
                  setEnable(true);
                }}
              >
                {t("quiet.review_plugin", { plugin: plugin.name })}
              </button>
            )}
          </div>
        ) : removed ? (
          <span className={styles.facts}>
            {t("settingsplugins.removed_off")}
          </span>
        ) : !owner ? (
          <PluginSwitchState plugin={plugin} />
        ) : (
          <input
            ref={enabler}
            className={styles.switch}
            type="checkbox"
            role="switch"
            aria-label={t("settingsplugins.enable_value1", {
              value1: plugin.name,
            })}
            checked={plugin.switch === "on"}
            disabled={
              action.isPending ||
              (plugin.switch !== "on" && !pluginCanEnable(plugin))
            }
            onChange={(e) =>
              e.target.checked
                ? switchOn(plugin, () => setEnable(false))
                : switchOff(plugin)
            }
          />
        )}
      </div>
      <p>{plugin.description}</p>
      {!owner && <p>{t("settings.owner_manages")}</p>}
      <p className={styles.facts}>
        {t(
          `category.${["capture", "organize", "recall", "develop", "agents", "data", "look"].includes(plugin.category) ? plugin.category : "data"}`,
        )}{" "}
        · {pluginOrigin(plugin)} · {plugin.version}
        {plugin.package_digest && (
          <>
            <br />
            <code>SHA-256 {plugin.package_digest}</code>
          </>
        )}
        {plugin.pinned_digest && (
          <>
            <br />
            <code>📌 SHA-256 {plugin.pinned_digest}</code>
          </>
        )}
      </p>
      {!!plugin.pinned_by_env && (
        <p className={styles.secret}>
          {t("settingsplugins.set_in_the_environment_2")}
          <code>SPUNTO_PLUGINS</code>
        </p>
      )}
      {removed && (
        <p className="notice">
          {t("settingsplugins.removed_plugin_code_is_no_longer_installed_its")}
        </p>
      )}
      {plugin.switch !== "on" && plugin.availability_reason && (
        <p className="notice">{pluginFacts(plugin)}</p>
      )}
      {plugin.state === "waiting" &&
        (aiCapabilities(plugin).length ? (
          <p className="notice">
            {pluginFacts(plugin)}
            {t("settingsplugins.it_stays_on_and_starts_working_once_that")}{" "}
            {aiOff ? (
              <>
                {t("settingsplugins.ai_is_off")}
                <AIOffHint />
              </>
            ) : (
              <Link href="/settings/ai">
                {t("settingsplugins.ai_settings")}
              </Link>
            )}
          </p>
        ) : (
          plugin.last_error && (
            <p className="notice">
              {pluginDiagnostic(plugin, plugin.last_error)}
            </p>
          )
        ))}
      {gardener && !removed && (
        <p>{t("settingsplugins.label_review_schedule")}</p>
      )}
      {plugin.id === "decision-journal" && plugin.origin === "bundled" && (
        <DueDecisionPreference />
      )}
      {!removed && query.data && (
        <SchemaForm
          key={id}
          schema={localizePluginSchema(plugin, query.data.schema)}
          optionLabel={(key, choice) => {
            if (!isBundledPlugin(plugin) || id === "semantic-search")
              return String(choice);
            if (id === "voice-memos" && key === "language" && choice === "auto")
              return t("choice.automatic");
          }}
          initial={{ ...query.data.values, ...deviceValues }}
          pluginId={id}
          secrets={query.data.secrets}
          advancedField={
            id === "label-suggestions" ? "confidence_threshold" : undefined
          }
          onSave={saveValues}
          onEdit={save.isSuccess ? save.reset : undefined}
          readOnly={!owner}
          busy={save.isPending}
        />
      )}
      {!removed && save.isSuccess && (
        <p role="status" className={styles.facts}>
          {t("settingsplugins.settings_saved")}
        </p>
      )}
      <ErrorLine error={save.error} />
      {!removed && <ErrorLine error={query.error} onRetry={query.refetch} />}
      {owner &&
        plugin.id === "label-suggestions" &&
        plugin.origin === "bundled" && (
          <AutoLabelPreview enabled={plugin.state === "enabled"} />
        )}
      {!removed && usesAI && !aiOff && (
        <>
          <h2>{t("settings.ai")}</h2>
          <AIRouting plugin={plugin} />
        </>
      )}
      {owner && plugin.state === "enabled" && (canRun || settingsCommand) && (
        <>
          <h2>
            {t(
              languageSettings
                ? "settingsplugins.settings"
                : "settingsplugins.run",
            )}
          </h2>
          {gardener && !result && (
            <p>
              <Link href="/review">{t("settingsplugins.open_review")}</Link>
            </p>
          )}
          <PluginCommands
            pluginId={id}
            settingsCommand={settingsCommand}
            where="palette"
            onResult={(value, origin) => {
              setResult(value);
              setCommandOrigin(origin);
            }}
          />
          {result && (
            <CommandResult
              value={result}
              origin={commandOrigin}
              onDismiss={() => setResult(null)}
            />
          )}
        </>
      )}
      <h2>{t("settingsplugins.activity")}</h2>
      <p className="muted">
        {data.last_run_at
          ? t("settingsplugins.last_run_value1", {
              value1: formatWhen(data.last_run_at),
            })
          : t("settingsplugins.no_runs_yet")}
        {data.state === "waiting"
          ? ""
          : data.last_error
            ? ` · ${pluginDiagnostic(plugin, data.last_error)}`
            : t("settingsplugins.no_failures")}
      </p>
      <h2>{t("collaboration.access")}</h2>
      <ul>
        {permissions(plugin).map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ul>
      {removed ? (
        <p className="muted">
          {t(
            "settingsplugins.access_above_describes_the_retained_plugin_no_plugin",
          )}
        </p>
      ) : (
        <p className="muted">{pluginFacts(plugin)}</p>
      )}
      {!removed && (
        <>
          {destinationDisclosure(plugin) && (
            <p>{destinationDisclosure(plugin)}</p>
          )}
          <h2>{t("settingsplugins.where_it_shows_up")}</h2>
          {locations.length ? (
            <ul>
              {locations.map((location) => (
                <li key={location.title}>
                  {plugin.state === "enabled" &&
                  "href" in location &&
                  location.href ? (
                    <Link href={location.href}>{location.title}</Link>
                  ) : (
                    location.title
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t("settingsplugins.settings_only")}</p>
          )}
        </>
      )}
      {!removed &&
        plugin.contributes?.mcp_tools?.map((tool) => (
          <p key={tool.name} className={styles.facts}>
            {t("settingsplugins.adds_agent_tool")}{" "}
            <code>
              {id}_{tool.name}
            </code>
            : {tool.description}
          </p>
        ))}
      <h2>{t("settingsplugins.stored_data")}</h2>
      <p className="muted">
        {recordCount === undefined ? "…" : plural(recordCount, "record")} ·{" "}
        {formatBytes(plugin.data_size_bytes ?? 0)}
        {t("settingsplugins.its_notes_stay_they_are_notes")}
      </p>
      {canDelete && (
        <button
          ref={remover}
          className="danger"
          onClick={() => setRemove(true)}
        >
          {t("settingsplugins.delete_this_plugin_s_data")}
        </button>
      )}
      {enable && canConfirmPlugin(plugin) && (
        <PermissionDialog
          plugin={plugin}
          opener={pinnedReviewer.current ?? enabler.current}
          onClose={() => setEnable(false)}
          busy={action.isPending}
          error={action.error}
          onEnable={() =>
            action.mutate(
              { plugin, on: true },
              { onSuccess: () => setEnable(false) },
            )
          }
        />
      )}
      {remove && canDelete && (
        <Dialog
          title={t("settingsplugins.delete_value1_s_data", {
            value1: plugin.name,
          })}
          opener={remover.current}
          onClose={() => setRemove(false)}
          footer={
            <>
              <button
                disabled={deletion.isPending}
                onClick={() => setRemove(false)}
              >
                {t("profilepanel.cancel")}
              </button>
              <button
                className="danger"
                disabled={
                  deletion.isPending || !pluginCountKnown(plugin.data_count)
                }
                onClick={() => deletion.mutate()}
              >
                {t("settingsplugins.delete_records", {
                  count: recordCount ?? "…",
                })}
              </button>
            </>
          }
        >
          <p>
            {t("settingsplugins.delete_records_description", {
              count: recordCount ?? "…",
            })}
          </p>
          <p>{t("settingsplugins.this_cannot_be_undone")}</p>
          <ErrorLine error={deletion.error} />
        </Dialog>
      )}
    </>
  );
}
