import {
  readBackgroundStyle,
  backgroundStyleKey,
  saveBackgroundStyle,
  type BackgroundStyle,
} from "../lib/background-style";
import { LanguagePicker } from "../components/core/LanguagePicker";
import { t, useLanguage } from "../lib/i18n";
import { useEffect, useState, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { currentOwner } from "../lib/query";
import { defaultTheme } from "../lib/theme-catalog";
import type { Preferences, Session } from "../lib/types";
import {
  readDeviceAppearance,
  applyAppearance,
  appearanceCards,
  appearanceReady,
  canonicalThemeId,
  resolvedAppearance,
  useFailedPack,
  type DeviceAppearance,
} from "./Appearance";
import { colorRoles } from "../../scripts/theme-contrast.mjs";
import ux from "./SettingsUX.module.css";
import { fold } from "../lib/text";
import { ErrorLine } from "./SettingsParts";
import styles from "./Feature.module.css";
import "../styles/theme-previews.css";

function readStored(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The current choice still works when browser storage is unavailable.
  }
}

export function AppearancePanel() {
  useLanguage();
  const query = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const manifest = useQuery({ queryKey: ["manifest"], queryFn: api.manifest });
  const client = useQueryClient();
  const [background, setBackground] = useState(() => {
    const active = document.documentElement.dataset.background;
    return active === "plain" ||
      active === "woodgrain" ||
      active === "engraved-edge"
      ? active
      : readBackgroundStyle();
  });
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === backgroundStyleKey || event.key === null)
        setBackground(readBackgroundStyle());
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);
  const [device, setDevice] = useState(readDeviceAppearance);
  const [face, setFace] = useState(
    () => device.reading ?? readStored("spunto-reading-face") ?? "serif",
  );
  const [size, setSize] = useState(
    () => device.size ?? readStored("spunto-text-size") ?? "m",
  );
  const [systemDark, setSystemDark] = useState(
    () => matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const cards = appearanceCards(manifest.data);
  const instance = canonicalThemeId(query.data?.theme ?? defaultTheme.id);
  const requested = device.theme ?? instance;
  const ready = appearanceReady(requested, manifest.data);
  const selected = resolvedAppearance(
    requested,
    device.theme ? device.accent : query.data?.theme_accent,
    cards,
  );
  const active = cards.find((card) => card.id === selected.theme);
  const offered = cards.filter((card) => !card.retired);
  const failedPack = useFailedPack();
  const [themeSearch, setThemeSearch] = useState("");
  const paletteOptions =
    offered.length > 8
      ? offered.filter((card) =>
          fold(card.name).includes(fold(themeSearch.trim())),
        )
      : offered;
  const accentName = active?.accents.find(
    (a) => a.id === selected.accent,
  )?.name;
  const save = useMutation({
    mutationFn: async (patch: Partial<Preferences>) => {
      const owner = currentOwner();
      const session = client.getQueryData<Session>(["session"])?.credential_id;
      const data = await api.saveSettings(patch);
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
    },
  });
  const show = () =>
    applyAppearance(
      selected.theme,
      device.mode,
      selected.accent,
      manifest.data?.plugins_rev,
    );
  useEffect(() => {
    if (query.data && ready) show();
    else document.documentElement.dataset.mode = device.mode;
  }, [
    query.data,
    manifest.data,
    ready,
    selected.theme,
    selected.accent,
    device.mode,
  ]);
  const storeDevice = (next: DeviceAppearance) => {
    document.cookie = `theme=${encodeURIComponent(JSON.stringify(next))}; Path=/; SameSite=Lax; Max-Age=31536000${location.protocol === "https:" ? "; Secure" : ""}`;
    setDevice(next);
    const choice = resolvedAppearance(
      next.theme ?? instance,
      next.theme ? next.accent : query.data?.theme_accent,
      cards,
    );
    if (appearanceReady(next.theme ?? instance, manifest.data))
      applyAppearance(
        choice.theme,
        next.mode,
        choice.accent,
        manifest.data?.plugins_rev,
      );
    else document.documentElement.dataset.mode = next.mode;
  };
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const changed = () => setSystemDark(media.matches);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  const setReading = (next: Pick<DeviceAppearance, "reading" | "size">) => {
    if (next.reading) {
      setFace(next.reading);
      store("spunto-reading-face", next.reading);
      document.documentElement.dataset.reading = next.reading;
    }
    if (next.size) {
      setSize(next.size);
      store("spunto-text-size", next.size);
      document.documentElement.dataset.size = next.size;
    }
    storeDevice({ ...device, ...next });
  };
  const dark =
    device.mode === "dark" || (device.mode === "system" && systemDark);
  return (
    <>
      <h1>{t("appearancepanel.appearance")}</h1>
      <LanguagePicker />
      <p className="muted">
        {t("appearancepanel.a_quiet_page_in_your_colours")}
      </p>
      {ready && requested !== selected.theme && (
        <p className={styles.facts}>
          {t("appearancepanel.saved_colour_pack_unavailable", {
            theme: defaultTheme.name,
          })}
        </p>
      )}
      {failedPack === selected.theme && (
        <div className={styles.between}>
          <p className="error" role="alert">
            {t("appearancepanel.pack_not_loaded", {
              name: active?.name ?? selected.theme,
              theme: defaultTheme.name,
            })}
          </p>
          <button type="button" onClick={show}>
            {t("app.try_again")}
          </button>
        </div>
      )}
      <h2>{t("appearance.background_style")}</h2>
      <p className="muted">{t("appearance.background_help")}</p>
      <div
        className="background-choices"
        role="group"
        aria-label={t("appearance.background_style")}
      >
        {(["plain", "woodgrain", "engraved-edge"] as const).map(
          (style: BackgroundStyle) => (
            <button
              type="button"
              key={style}
              aria-pressed={background === style}
              className="background-choice"
              onClick={() => {
                setBackground(style);
                saveBackgroundStyle(style);
              }}
            >
              <span
                aria-hidden="true"
                className={`background-preview ${style}`}
              />
              <span className="background-choice-label">
                {t(`appearance.background_${style}`)}
                {background === style && <span aria-hidden="true">✓</span>}
              </span>
            </button>
          ),
        )}
      </div>
      <h2>{t("appearance.colour_theme")}</h2>
      {active?.retired && (
        <p className={styles.facts}>
          {t("appearance.using_theme", { name: active.name })}
        </p>
      )}
      <label className={`${styles.row} ${styles.formField}`}>
        <span>{t("appearancepanel.use_a_different_theme_on_this_device")}</span>
        <input
          className={styles.switch}
          type="checkbox"
          role="switch"
          checked={!!device.theme}
          onChange={(event) =>
            storeDevice(
              event.target.checked
                ? { ...device, theme: selected.theme, accent: selected.accent }
                : { ...device, theme: undefined, accent: undefined },
            )
          }
        />
      </label>
      {device.theme && (
        <p className={styles.facts}>
          {t("appearancepanel.other_devices_theme", {
            theme:
              cards.find((card) => card.id === instance)?.name ??
              t("appearancepanel.the_instance_theme"),
          })}
        </p>
      )}
      <div className={styles.between}>
        <span role="status" className={styles.facts}>
          {[
            active?.name,
            accentName,
            t(dark ? "appearance.mode.dark" : "appearance.mode.light"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {active && active.id !== defaultTheme.id && (
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => {
              setThemeSearch("");
              if (device.theme)
                storeDevice({
                  ...device,
                  theme: defaultTheme.id,
                  accent: null,
                });
              else save.mutate({ theme: defaultTheme.id });
            }}
          >
            {t("uxsettings.palette")}
          </button>
        )}
      </div>
      {offered.length > 8 && (
        <label className={styles.formField}>
          {t("uxsettings.find_theme")}
          <input
            className="field"
            type="search"
            value={themeSearch}
            onChange={(event) => setThemeSearch(event.target.value)}
          />
        </label>
      )}
      {!paletteOptions.length && (
        <div className={styles.between}>
          <span role="status">{t("uxsettings.no_match")}</span>
          <button type="button" onClick={() => setThemeSearch("")}>
            {t("uxsettings.clear")}
          </button>
        </div>
      )}
      <div className={`${styles.themes} ${ux.gallery}`}>
        {paletteOptions.map((card) => {
          const palette = dark ? card.dark : card.light;
          const colors = palette
            ? (Object.fromEntries(
                colorRoles.map((role) => [`--${role}`, palette[role]]),
              ) as CSSProperties)
            : undefined;
          return (
            <button
              className={styles.theme}
              key={card.id}
              aria-label={card.name}
              aria-describedby={`theme-${card.id}-about`}
              aria-pressed={selected.theme === card.id}
              disabled={save.isPending || card.status !== "available"}
              onClick={() =>
                device.theme
                  ? storeDevice({
                      ...device,
                      theme: card.id,
                      accent: card.id === device.theme ? device.accent : null,
                    })
                  : save.mutate({ theme: card.id })
              }
            >
              <span
                className={styles.preview}
                data-theme-preview={card.id}
                style={colors}
                aria-hidden="true"
              ></span>
              <span className={styles.themeName}>
                {card.name}
                {selected.theme === card.id ? " ✓" : ""}
                <small id={`theme-${card.id}-about`}>
                  {card.status === "failed"
                    ? (card.reason ??
                      t("appearancepanel.this_pack_is_unavailable"))
                    : (card.description ??
                      t("appearance.installed_colour_pack"))}
                </small>
              </span>
            </button>
          );
        })}
      </div>
      {!!active?.accents.length && (
        <>
          <h2>{t("appearancepanel.accent")}</h2>
          <div
            className={`${styles.segments} ${ux.choice}`}
            role="group"
            aria-label={t("appearancepanel.accent")}
          >
            {[
              { ...active, id: null, name: t("appearancepanel.default") },
              ...active.accents,
            ].map((choice) => (
              <button
                key={choice.id ?? "default"}
                aria-pressed={selected.accent === choice.id}
                disabled={save.isPending}
                onClick={() =>
                  device.theme
                    ? storeDevice({ ...device, accent: choice.id })
                    : save.mutate({ theme_accent: choice.id })
                }
              >
                <span
                  className={ux.swatch}
                  aria-hidden="true"
                  style={{
                    backgroundColor: (dark ? choice.dark : choice.light)
                      ?.accent,
                  }}
                />
                {choice.name}
              </button>
            ))}
          </div>
        </>
      )}
      <ErrorLine error={save.error} />
      <h2>{t("appearancepanel.mode")}</h2>
      <div
        className={`${styles.segments} ${ux.choice}`}
        role="group"
        aria-label={t("appearancepanel.mode")}
      >
        {(["system", "light", "dark"] as const).map((mode) => (
          <button
            key={mode}
            aria-pressed={device.mode === mode}
            onClick={() => storeDevice({ ...device, mode })}
          >
            {t(`appearance.mode.${mode}`)}
          </button>
        ))}
      </div>
      <h2>{t("appearancepanel.reading_face")}</h2>
      <div
        className={`${styles.segments} ${ux.choice}`}
        role="group"
        aria-label={t("appearancepanel.reading_face")}
      >
        {(["serif", "sans"] as const).map((value) => (
          <button
            key={value}
            aria-pressed={face === value}
            onClick={() => {
              setReading({ reading: value });
            }}
          >
            {t(`appearance.reading.${value}`)}
          </button>
        ))}
      </div>
      <h2>{t("appearancepanel.text_size")}</h2>
      <div
        className={`${styles.segments} ${ux.choice}`}
        role="group"
        aria-label={t("appearancepanel.text_size")}
      >
        {(
          [
            ["s", t("appearancepanel.small_16")],
            ["m", t("appearancepanel.medium_17")],
            ["l", t("appearancepanel.large_19")],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            aria-pressed={size === value}
            onClick={() => {
              setReading({ size: value });
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <p className={styles.facts}>
        {t("appearancepanel.mode_reading_face_and_text_size_apply_to")}
      </p>
      <div className={styles.between}>
        <span role="status" className={styles.facts}>
          {t(
            face === "sans"
              ? "appearance.reading.sans"
              : "appearance.reading.serif",
          )}{" "}
          · {size.toUpperCase()}
        </span>
        {(face !== "serif" || size !== "m") && (
          <button
            type="button"
            onClick={() => {
              setReading({ reading: "serif", size: "m" });
            }}
          >
            {t("uxsettings.reset_font")}
          </button>
        )}
      </div>
      <p className={`note-body ${ux.sample}`}>
        <strong>{t("uxsettings.preview")}</strong>
        <br />
        {t("appearancepanel.leave_room_for_the_next_thought")}
      </p>
      <ErrorLine error={query.error} onRetry={query.refetch} />
    </>
  );
}
