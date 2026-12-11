import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SettingsPage } from "../src/features/Settings";
import {
  readBackgroundStyle,
  backgroundStyleKey,
  followBackgroundStyle,
} from "../src/lib/background-style";
import { readDeviceAppearance } from "../src/features/Appearance";
import { api } from "../src/lib/api";
import * as auth from "../src/lib/query";
import type { Preferences } from "../src/lib/types";

afterEach(() => {
  cleanup();
  localStorage.removeItem(backgroundStyleKey);
  delete document.documentElement.dataset.background;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.cookie = "theme=; Max-Age=0; Path=/";
});
it("preserves saved retired palettes and offers only current choices when switching", async () => {
  document.cookie = `theme=${encodeURIComponent(JSON.stringify({ theme: "elettrica", mode: "system" }))}; Path=/`;
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  let settings: Preferences = {
    theme: "corallo",
    plugin_order: [],
    hidden_views: [],
    hidden_mcp_tools: [],
  };
  vi.spyOn(api, "settings").mockImplementation(async () => settings);
  const save = vi
    .spyOn(api, "saveSettings")
    .mockImplementation(async (patch) => {
      settings = { ...settings, ...patch };
      return settings;
    });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["settings"], settings);
  client.setQueryData(["session"], {
    owner_id: "fixture-owner",
    credential_id: "fixture-session",
  });
  vi.spyOn(auth, "currentOwner").mockReturnValue("fixture-owner");
  const view = () => (
    <QueryClientProvider client={client}>
      <SettingsPage section="appearance" />
    </QueryClientProvider>
  );
  const first = render(view());
  const user = userEvent.setup();
  for (const name of ["Carta", "Salvia", "Elettrica", "Prugna", "Aegean"])
    expect(screen.getByRole("button", { name })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Ardesia" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Corallo" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Red Ochre" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Elettrica", pressed: true }),
  ).toBeTruthy();
  expect(document.documentElement.dataset.theme).toBe("elettrica");
  expect(readBackgroundStyle()).toBe("woodgrain");
  await user.click(screen.getByRole("button", { name: "Engraved edge" }));
  expect(readBackgroundStyle()).toBe("engraved-edge");
  expect(document.documentElement.dataset.background).toBe("engraved-edge");
  await user.click(screen.getByRole("button", { name: "Dark" }));
  expect(readDeviceAppearance()).toMatchObject({
    theme: "elettrica",
    mode: "dark",
  });
  expect(settings.theme).toBe("corallo");
  expect(readBackgroundStyle()).toBe("engraved-edge");
  expect(save).not.toHaveBeenCalled();
  first.unmount();
  render(view());
  expect(
    screen
      .getByRole("button", { name: "Engraved edge" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(document.documentElement.dataset.theme).toBe("elettrica");
  expect(document.documentElement.dataset.mode).toBe("dark");
  await user.click(
    screen.getByRole("switch", {
      name: "Use a different theme on this device",
    }),
  );
  expect(readDeviceAppearance().theme).toBeUndefined();
  expect(document.documentElement.dataset.theme).toBe("corallo");
  expect(document.documentElement.dataset.mode).toBe("dark");
  expect(screen.getByText("Using Corallo")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Elettrica", pressed: false }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Ardesia" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Corallo" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Prugna" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({ theme: "spunto-prugna" }),
  );
  await waitFor(() =>
    expect(document.documentElement.dataset.theme).toBe("spunto-prugna"),
  );
  expect(screen.queryByText("Using Corallo")).toBeNull();
  expect(readBackgroundStyle()).toBe("engraved-edge");
  expect(document.documentElement.dataset.background).toBe("engraved-edge");
  client.clear();
});

it("keeps background selection and the live page synchronized with another tab", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["settings"], {
    theme: "carta",
    plugin_order: [],
    hidden_views: [],
    hidden_mcp_tools: [],
  });
  client.setQueryData(["manifest"], { ui: 1, plugins_rev: 0, plugins: [] });
  localStorage.setItem(backgroundStyleKey, "plain");
  followBackgroundStyle();
  render(
    <QueryClientProvider client={client}>
      <SettingsPage section="appearance" />
    </QueryClientProvider>,
  );
  const selected = (label: string) =>
    screen.getByRole("button", { name: label }).getAttribute("aria-pressed");
  expect(selected("Plain")).toBe("true");
  act(() => {
    localStorage.setItem(backgroundStyleKey, "artwork");
    window.dispatchEvent(
      new StorageEvent("storage", { key: backgroundStyleKey }),
    );
  });
  expect(selected("Woodgrain")).toBe("true");
  expect(document.documentElement.dataset.background).toBe("woodgrain");
  act(() => {
    localStorage.setItem(backgroundStyleKey, "plain");
    window.dispatchEvent(
      new StorageEvent("storage", { key: backgroundStyleKey }),
    );
  });
  expect(selected("Plain")).toBe("true");
  expect(document.documentElement.dataset.background).toBe("plain");
  act(() => {
    localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
  });
  expect(selected("Woodgrain")).toBe("true");
  expect(document.documentElement.dataset.background).toBe("woodgrain");
  client.clear();
});

it("keeps the active background visibly selected when storage writes fail", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["settings"], {
    theme: "spunto-prugna",
    plugin_order: [],
    hidden_views: [],
    hidden_mcp_tools: [],
  });
  client.setQueryData(["manifest"], { ui: 1, plugins_rev: 0, plugins: [] });
  localStorage.setItem(backgroundStyleKey, "woodgrain");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Read-only storage", "QuotaExceededError");
  });
  const view = () => (
    <QueryClientProvider client={client}>
      <SettingsPage section="appearance" />
    </QueryClientProvider>
  );
  const first = render(view());
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Plain" }));
  expect(readBackgroundStyle()).toBe("woodgrain");
  expect(document.documentElement.dataset.background).toBe("plain");

  first.unmount();
  render(view());
  const plain = screen.getByRole("button", { name: "Plain", pressed: true });
  const woodgrain = screen.getByRole("button", {
    name: "Woodgrain",
    pressed: false,
  });
  plain.focus();
  await user.tab();
  expect(document.activeElement).toBe(woodgrain);
  expect(within(plain).getByText("✓")).toBeTruthy();
  expect(within(woodgrain).queryByText("✓")).toBeNull();
  expect(document.documentElement.dataset.theme).toBe("spunto-prugna");
  client.clear();
});
