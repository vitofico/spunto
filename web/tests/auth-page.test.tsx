import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AuthPage from "../src/pages/Auth";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";

const auth = vi.hoisted(() => ({
  login: vi.fn().mockResolvedValue(undefined),
  register: vi.fn().mockResolvedValue(undefined),
  setup: vi.fn().mockResolvedValue(undefined),
  error: null,
}));
vi.mock("../src/lib", () => ({ useAuth: () => auth }));
beforeEach(() => {
  window.history.replaceState({}, "", "/login");
  vi.spyOn(api, "authOptions").mockResolvedValue({ mode: "local" });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});
it("explains the existing password-only owner login and submits only that password", async () => {
  render(<AuthPage />);
  expect(
    await screen.findByRole("heading", { name: "Unlock your Spunto" }),
  ).toBeTruthy();
  expect(screen.getByText(/existing owner password/)).toBeTruthy();
  expect(screen.getByText(/There is no username to enter/)).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  const password = screen.getByLabelText("Password");
  expect(password.getAttribute("autocomplete")).toBe("current-password");
  expect(
    document.querySelector<HTMLInputElement>('input[autocomplete="username"]')
      ?.value,
  ).toBe("owner");
  expect(screen.queryByText(/Use at least/)).toBeNull();
  const user = userEvent.setup();
  await user.type(password, "correct horse battery");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(auth.login).toHaveBeenCalledExactlyOnceWith("correct horse battery");
  expect(auth.setup).not.toHaveBeenCalled();
});
it("keeps first-time setup distinct from unlocking an existing home", async () => {
  render(<AuthPage setup />);
  expect(
    screen.queryByRole("heading", { name: "Unlock your Spunto" }),
  ).toBeNull();
  expect(screen.getByText(/setup code printed in the server log/)).toBeTruthy();
  expect(screen.getByText("Use at least 12 characters.").id).toBe(
    "auth-minimum",
  );
  expect(
    screen
      .getByLabelText("Choose your password")
      .getAttribute("aria-describedby"),
  ).toContain("auth-minimum");
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Setup code"), "fixture-code");
  await user.type(
    screen.getByLabelText("Choose your password"),
    "correct horse battery",
  );
  await user.click(screen.getByRole("button", { name: "Create your home" }));
  expect(auth.setup).toHaveBeenCalledExactlyOnceWith(
    "fixture-code",
    "correct horse battery",
  );
  expect(auth.login).not.toHaveBeenCalled();
});

it("uses the browser SSO flow without a password or provider secret", async () => {
  vi.mocked(api.authOptions).mockResolvedValue({
    mode: "oidc",
    login_url: "/api/v1/auth/oidc/start",
  });
  render(<AuthPage />);
  const link = await screen.findByRole("link", { name: "Continue with SSO" });
  expect(link.getAttribute("href")).toBe("/api/v1/auth/oidc/start");
  await waitFor(() => expect(screen.queryByLabelText("Password")).toBeNull());
  expect(auth.login).not.toHaveBeenCalled();
});

it("supports standalone hosted username/password with no provider or registration", async () => {
  vi.mocked(api.authOptions).mockResolvedValue({
    mode: "hosted",
    password_enabled: true,
    registration_enabled: false,
    oidc_enabled: false,
  });
  render(<AuthPage />);
  const username = await screen.findByLabelText("Username");
  expect(screen.queryByRole("link", { name: /Continue with/ })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Create an account" }),
  ).toBeNull();
  const user = userEvent.setup();
  await user.type(username, "Alice.1");
  await user.type(screen.getByLabelText("Password"), "safe passphrase");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(auth.login).toHaveBeenCalledExactlyOnceWith(
    "safe passphrase",
    "Alice.1",
  );
  expect(auth.register).not.toHaveBeenCalled();
});

it("offers optional configured SSO alongside hosted password sign-in", async () => {
  vi.mocked(api.authOptions).mockResolvedValue({
    mode: "hosted",
    password_enabled: true,
    registration_enabled: false,
    oidc_enabled: true,
    label: "Authentik",
    login_url: "/api/v1/auth/oidc/start",
  });
  render(<AuthPage />);
  expect(await screen.findByLabelText("Username")).toBeTruthy();
  expect(screen.getByLabelText("Password")).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: "Continue with Authentik" })
      .getAttribute("href"),
  ).toBe("/api/v1/auth/oidc/start");
});

it("registers only when enabled, confirms the password and never asks for email", async () => {
  vi.mocked(api.authOptions).mockResolvedValue({
    mode: "hosted",
    password_enabled: true,
    registration_enabled: true,
    oidc_enabled: false,
  });
  render(<AuthPage />);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Create an account" }),
  );
  expect(screen.getByText("Use at least 8 characters.")).toBeTruthy();
  await user.type(screen.getByLabelText("Username"), "New_person");
  await user.type(screen.getByLabelText("Password"), "new passphrase");
  await user.type(
    screen.getByLabelText("Confirm password"),
    "wrong passphrase",
  );
  await user.click(screen.getByRole("button", { name: "Create account" }));
  expect(screen.getByRole("alert").textContent).toBe(
    "The passwords do not match.",
  );
  expect(auth.register).not.toHaveBeenCalled();
  await user.clear(screen.getByLabelText("Confirm password"));
  await user.type(screen.getByLabelText("Confirm password"), "new passphrase");
  expect(screen.queryByLabelText(/email/i)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Create account" }));
  expect(auth.register).toHaveBeenCalledExactlyOnceWith(
    "New_person",
    "new passphrase",
  );
});

it("does not turn a signup URL into permission to register", async () => {
  window.history.replaceState({}, "", "/login?register=1");
  vi.mocked(api.authOptions).mockResolvedValue({
    mode: "hosted",
    password_enabled: true,
    registration_enabled: false,
    oidc_enabled: false,
  });
  render(<AuthPage />);
  await screen.findByText(/Username\/password signup is disabled/);
  expect(screen.queryByLabelText("Confirm password")).toBeNull();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
});

it("waits for trustworthy options and can retry instead of guessing password-only mode", async () => {
  vi.mocked(api.authOptions).mockRejectedValueOnce(new Error("offline"));
  render(<AuthPage />);
  await screen.findByRole("alert");
  expect(screen.queryByLabelText("Password")).toBeNull();
  vi.mocked(api.authOptions).mockResolvedValue({
    mode: "hosted",
    password_enabled: true,
    oidc_enabled: false,
  });
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByLabelText("Username")).toBeTruthy();
});

it("keeps the password field focused, selected and marked after a wrong password", async () => {
  auth.login.mockRejectedValueOnce(new ApiError(401, "wrong_password"));
  render(<AuthPage />);
  const password = (await screen.findByLabelText(
    "Password",
  )) as HTMLInputElement;
  const message = document.getElementById("auth-message")!;
  // The message line exists before any error, so nothing moves when one appears.
  expect(message.textContent).toBe("");
  const user = userEvent.setup();
  await user.type(password, "wrong horse");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("That password didn’t work.")).toBe(message);
  expect(password.getAttribute("aria-invalid")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(password));
  expect(password.selectionStart).toBe(0);
  expect(password.selectionEnd).toBe("wrong horse".length);
});

it("says how long to wait when the server backs off", async () => {
  // Keep the initial countdown stable while asynchronous user events settle.
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 0, 1));
  auth.login.mockRejectedValueOnce(
    new ApiError(429, "rate_limited", undefined, undefined, 42),
  );
  render(<AuthPage />);
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Password"), "guess");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "Too many tries. Try again in 42 seconds.",
    ),
  );
  expect(
    screen.getByRole("button", { name: "Sign in" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(screen.getByLabelText("Password").hasAttribute("aria-invalid")).toBe(
    false,
  );
});

it("announces the wait once and its end, not every second", async () => {
  vi.useFakeTimers();
  try {
    auth.login.mockRejectedValueOnce(
      new ApiError(429, "rate_limited", undefined, undefined, 5),
    );
    render(<AuthPage />);
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "guess" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await act(async () => {});
    const alert = screen.getByRole("alert");
    const said = alert.textContent;
    expect(said).toBe("Too many tries. Try again in 5 seconds.");
    act(() => void vi.advanceTimersByTime(2000));
    expect(
      screen.getByText("Too many tries. Try again in 3 seconds."),
    ).toBeTruthy();
    expect(alert.textContent).toBe(said);
    act(() => void vi.advanceTimersByTime(3000));
    expect(alert.textContent).toBe("You can try again now.");
  } finally {
    vi.useRealTimers();
  }
});

it("shows the plain-HTTP band where the password is typed", async () => {
  render(<AuthPage band={<div className="banner">Not encrypted</div>} />);
  expect(await screen.findByText("Not encrypted")).toBeTruthy();
});

it("conceals the password again when leaving the tab or submitting the form", async () => {
  render(<AuthPage />);
  const user = userEvent.setup();
  const password = await screen.findByLabelText("Password");
  await user.type(password, "fixture");
  const show = () =>
    user.click(screen.getByRole("button", { name: "Show password" }));
  await show();
  expect(password.getAttribute("type")).toBe("text");
  window.dispatchEvent(new Event("pagehide"));
  await waitFor(() => expect(password.getAttribute("type")).toBe("password"));
  await show();
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(password.getAttribute("type")).toBe("password");
});

it("focuses mismatched confirmation and clears the stale warning while correcting it", async () => {
  vi.mocked(api.authOptions).mockResolvedValue({
    mode: "hosted",
    password_enabled: true,
    registration_enabled: true,
  });
  render(<AuthPage />);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Create an account" }),
  );
  await user.type(screen.getByLabelText("Username"), "Example");
  await user.type(screen.getByLabelText("Password"), "fixture password");
  const confirmation = screen.getByLabelText("Confirm password");
  await user.type(confirmation, "different password");
  await user.click(screen.getByRole("button", { name: "Create account" }));
  expect(document.activeElement).toBe(confirmation);
  expect(confirmation.getAttribute("aria-invalid")).toBe("true");
  await user.clear(confirmation);
  expect(confirmation.hasAttribute("aria-invalid")).toBe(false);
  expect(screen.getByRole("alert").textContent).toBe("");
});

it.each([
  ["sso_failed", /did not finish or took too long/],
  ["sso_unavailable", /unavailable right now/],
  ["provider<text>", /did not finish or took too long/],
])(
  "says once why single sign-on sent the browser back: %s",
  async (code, text) => {
    window.history.replaceState(
      {},
      "",
      "/?register=1&sign_in=" + encodeURIComponent(code),
    );
    vi.mocked(api.authOptions).mockResolvedValue({
      mode: "oidc",
      login_url: "/api/v1/auth/oidc/start",
    });
    render(<AuthPage />);
    expect((await screen.findByRole("alert")).textContent).toMatch(text);
    expect(document.body.textContent).not.toContain("provider<text>");
    expect(
      await screen.findByRole("link", { name: "Continue with SSO" }),
    ).toBeTruthy();
    expect(window.location.search).toBe("?register=1");
  },
);
