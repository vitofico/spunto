import { useEffect, useState } from "react";
import { t } from "./i18n";

const known = new Map([
  ["sso_unavailable", "auth.sso_unavailable"],
  ["identity_mismatch", "auth.sso_identity_mismatch"],
  ["link_unavailable", "auth.sso_link_unavailable"],
  ["account_closed", "auth.sso_account_closed"],
]);

/** Why single sign-on sent the browser back here, said once and then dropped from the address. */
export function useSSOProblem() {
  const [code] = useState(() =>
    new URLSearchParams(window.location.search).get("sign_in"),
  );
  useEffect(() => {
    if (code === null) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("sign_in");
    history.replaceState(history.state, "", url);
  }, [code]);
  if (code === null) return null;
  return t(known.get(code) ?? "auth.sso_failed");
}
