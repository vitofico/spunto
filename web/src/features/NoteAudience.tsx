import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { currentSession, useHosted } from "../lib/query";
import { t, useLanguage } from "../lib/i18n";

/** Private controls processing; workspace membership and direct grants control readers. */
export function NoteAudience({
  privateNote = false,
}: {
  privateNote?: boolean;
}) {
  useLanguage();
  const hosted = useHosted();
  const session = currentSession();
  const spaces = useQuery({
    queryKey: ["workspaces"],
    queryFn: api.workspaces,
    enabled: hosted,
  });
  const space = spaces.data?.workspaces.find(
    (item) => item.id === session?.workspace_id,
  );
  return (
    <p className="muted">
      {t(
        !hosted || space?.personal
          ? "audience.personal"
          : space
            ? "audience.space"
            : "audience.shared",
        { name: space?.name ?? "" },
      )}{" "}
      {privateNote && t("audience.private")}
    </p>
  );
}
