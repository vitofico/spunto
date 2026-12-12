import { api } from "./api";
export type OutgoingGrant = {
  note_id: string;
  title: string;
  user_id: string;
  username?: string;
  email?: string;
  role: "editor" | "viewer";
  expires_at?: string | null;
};
export const outgoingShares = (cursor?: string) =>
  api.request<{ grants: OutgoingGrant[]; next_cursor?: string | null }>(
    "/api/v1/note-shares/outgoing" +
      (cursor ? `?${new URLSearchParams({ cursor })}` : ""),
  );
