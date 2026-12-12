# Operator-installed plugins and colour packs

M8 adds trusted, in-process Python plugins. Installation belongs to the operator: there is no upload endpoint or marketplace. Honest plugins use the permission-checked host API; Python code is not sandboxed. Review the source before installing it. Plugin code can otherwise access the process, its environment and its database directly.

Put a pure-Python folder in `SPUNTO_PLUGINS_DIR` (default `$SPUNTO_DATA_DIR/plugins`). Its `plugin.toml` uses API `1.0` and an entry such as `plugin:plugin`; `plugin.py` exports the matching `spunto.host.Plugin`. Relative imports work inside a private namespace, without adding the folder to the process's import path. Installed packages in a derived image register an entry in the `spunto.plugins` group pointing to `package.module:plugin` and ship `plugin.toml` beside that module. Discovery reads metadata; code imports only when the plugin is enabled. Installation and updates require a server restart.

The reviewed plugin contract supports API `1.0` and retains first-party `0.4` and `0.9` compatibility. This contract approval does not certify arbitrary third-party code or replace the required runtime harness and deployment checks. Unsupported versions, unreadable manifests and conflicting IDs appear as separate Failed cards. Built-in IDs cannot be replaced. An error in one operator plugin does not prevent server startup.

Removing an operator folder/package requires a restart. Its retained catalog card becomes Removed/Off: code, commands, settings forms and enable actions are unavailable while stored data and plugin-authored notes remain. The card reports actual Built-in/Operator-installed/Unknown origin; older metadata can honestly remain Unknown. `SPUNTO_PLUGINS` still locks a known missing ID, but missing code cannot activate; an unknown ID is a configuration error. Use the card's web Stored data action for an explicit owner-session cleanup. The confirmation uses real scoped counts, keeps notes, and leaves the Removed card at zero data; an environment lock does not prohibit cleanup. Android opens the same-root web owner-sign-in page for this action, without passing a device token in a URL. Changing a plugin's registered folder/entrypoint source identity under the same ID clears prior grants and requires fresh approval. Folder identity follows its resolved folder path; entrypoint identity follows its distribution/name/value registration. This mechanism does not hash Python file contents.

Run `spunto plugin check <folder>` before installation. This checks TOML, permissions, contribution budgets, API compatibility, the local entry path and Python syntax without importing code, opening a database or requiring server configuration. Runtime handlers and payloads must also pass the real-SQLite `spunto.host.testing` harness. The example in `examples/plugins/word-count` demonstrates a stored panel and the same async API as bundled plugins.

Restart the server after adding, changing or removing a colour pack, then refresh/sync clients to obtain its validated catalog. Previously cached tokens remain available offline. Colour packs live in `SPUNTO_THEMES_DIR` (default `$SPUNTO_DATA_DIR/themes`). Each folder has `plugin.toml` with `kind = "theme"`, an ID, name, version and `tokens = 1`, plus `theme.toml` with `[light]` and `[dark]`. Both modes supply the sixteen `#RRGGBB` roles: `paper`, `raised`, `sunken`, `ink`, `ink-2`, `ink-3`, `rule`, `rule-strong`, `field`, `accent`, `accent-strong`, `accent-soft`, `on-accent`, `highlight`, `danger` and `warn`. Optional `[accents.<id>]` entries have a name and light/dark accent-role overrides. Every resolved mode/accent must pass contrast validation. Extra TOML keys are ignored; packs cannot load code, fonts or layout rules. Invalid packs have a disabled card naming the failing pair or field. Built-in IDs are reserved. Aegean uses `spunto-aegean` so packs named `aegean` remain available.

The client manifest gains `theme_catalog`, an array of cards with `id`, `name`, `status` (`available` or `failed`), optional `reason`, `tokens: 1` and `accents`. Available cards also contain complete `light` and `dark` token maps; accent entries have `id`, `name` and complete resolved `light`/`dark` maps. Each explicit accent supplies `accent`, `accent-strong`, `accent-soft` and `on-accent` in both modes. The picker shows an Accent row when `accents` has at least one explicit entry, alongside a separate Default/null choice; the built-ins have no extra entries. The selected `theme` remains `{id, tokens, light, dark}` and additionally carries `accent` when selected. Instance preferences add `theme_accent`, a nullable accent ID; `null` chooses the pack's default. A missing or failed saved pack resolves to Carta while its stored owner preference remains recoverable.

Anyone may GET `/api/v1/themes/{id}.css`, optionally with `?accent=<id>`. The server generates only validated, scoped colour variables. Responses carry an ETag of their exact bytes and `Cache-Control: no-cache`; a matching request returns 304. Unknown or failed packs and unknown accents return 404. Clients cache the manifest tokens for offline use. Appearance code and device overrides remain client-owned.

The optional manifest `needs` list contains `{setting, reason}` entries naming declared settings. Empty requirements leave a switched-on plugin Waiting with that sentence; secrets still come only from the environment. A plugin can call `await ctx.report_status(stable_code_or_none)` to report a bounded lowercase status code under its current generation and writable credential. It cannot change lifecycle state through this call.

Email in requires an explicit `imaps://host[:port]`, username, folder and allowed From addresses; `SPUNTO_PLUGIN_EMAIL_IN_PASSWORD` (or `_FILE`) supplies its password. Telegram requires numeric account IDs and `SPUNTO_PLUGIN_TELEGRAM_BOT_TOKEN` (or `_FILE`). Both are off by default, create notes with `origin=external` and `machine=false`, and cannot read existing notes. An email address allowlist is a filter on the From header, not proof of sender authenticity. Telegram accepts private chats with matching sender/chat ID and a non-bot sender. These plugins send no replies or notifications.

IMAP uses verified TLS with hostname SNI and pins validated DNS answers to numeric TCP connections. Explicitly configured private LAN addresses are allowed; loopback, link-local, metadata and the server's own destinations are blocked. `ctx.imap_read` exposes only read-only SELECT, UID SEARCH and bounded BODY.PEEK, through the plugin's small thread pool. It allows five messages of at most 256 KiB each, with a 35-second async deadline and socket/operation deadlines inside the worker. Cancellation prevents subsequent local writes; an already running Python thread can finish its bounded protocol operation. Raw IMAP errors and its debug ring are suppressed; owner status contains stable codes.

The worker checks its absolute deadline before and after every socket receive/send, including fragmented lines and literals; a peer cannot prolong the job by trickling bytes. Server-owned hostnames are resolved and their addresses are denied even through another hostname. MIME parsing and HTML extraction run off the event loop in the same bounded plugin pool. New invalid configured destinations are rejected before storing settings; legacy invalid destinations remain visible as Waiting without preventing startup.

Polls are persistent jobs, normally one minute apart. UIDVALIDITY/UID and Telegram update IDs advance after successful per-message note creation (or an explicitly ignored disallowed sender). Stable note receipts make retries after a checkpoint-write failure idempotent. The host's five-per-day unattended creation budget applies to each plugin; a budget stop leaves the next message pending and retries hourly. Oversized or unsupported text/media remains at its checkpoint with a status code, for the operator to resolve in the mailbox or bot client. Email prefers plain text, extracts visible text from HTML without scripts/styles, and never loads remote content. Telegram preserves text or captions. Attachment-only messages require operator resolution; neither plugin has attachment grants, and neither silently truncates words.

`ctx.notes.create(..., request_id=...)` returns the new note on its first successful call. A replay returns the immutable creation acknowledgement (`id`, initial `version`, `created_at`, `origin`, `machine`, `replayed: true`), without current body or flags. Existing older receipts guarantee only `id` and `replayed`. Replays do not resurrect deleted notes or consume the daily creation budget again, and they remain successful after the owner edits, hides or trashes the note. Call `ctx.notes.get(id)` separately when a current note is needed; its read permission and privacy checks still apply. Ask, Digest, Develop and Translate use only the acknowledged ID; the importers' ordinary creates use no request receipt.

## Collections

Enable **Collections** in Settings → Plugins. Open **Collections** in library navigation, or use **Add to collection** from a note. You can add that note to an existing collection or start a new one. Choose source notes, arrange them, pin important ones, and optionally add a goal or an introduction. Saving a collection keeps links and revision references. Removing a source or deleting a collection leaves the notes in the library. Previously saved Context Packs and drafts appear in Collections.

To start from a goal, enable **Note assistance** through the link in Collections. Review the configured AI route and its permissions in Settings before enabling it. Enter a goal and choose **Find notes** to see suggested notes with supporting passages and a draft introduction. You can refine the proposal in plain language. Suggestions change independently of the notes you have already chosen. Review the proposed notes and introduction, then use **Save collection** to keep your selection. A suggested introduction keeps the note revisions it cites. Clear that introduction before removing one of its source notes. Manual collections are available with AI off.

On a saved collection, **What’s new?** checks for relevant notes created or edited since the collection was last saved and revisions to linked notes. The displayed goal and any refinement go to the configured provider only when you request assistance. For a saved private collection, enter a separate search phrase before checking for updates. Private and machine-written notes are excluded from model input. Changes to linked notes stay pending until you accept the new revision and save. **Ask about these notes** starts a conversation scoped to eligible linked notes. The collection’s introduction and title stay in Collections.

**Use brief** shows the Markdown and the agent permissions that apply. Copy it to the clipboard or keep a private note copy for offline reading and export. A private note copy is a snapshot and requires current source revisions. Agent tools retain their existing names, `context-packs_list` and `context-packs_get`. When exposed, they recheck source visibility and private and external permissions on every call. Editing Collections and checking for updates require a connection.

## Decision journal

Enable **Decision journal** in Settings → Plugins. As the space owner, you can turn on **Decision** while writing a new note on web or Android. Keep writing in the same editor and optionally add your rationale and a review date. Saving creates one note that appears in both the timeline and **Decisions**.

Open **Decisions** from main navigation. The manager puts due decisions first and lets you search decision text, filter by status, or show only reviews that are due. Open any decision to see the original note, status, review date, and linked outcome history.

Enter what you decided and continue. With **Note assistance** enabled and a chat model configured, Spunto looks for relevant non-private notes and shows supporting passages and related existing decisions. Review your wording and any proposed rationale, alternatives, or open questions before saving a distinct decision. Without evidence or a working model, continue with your own wording. Choosing an existing decision opens an editable update for that decision. Saving the update adds a linked journal entry and keeps the original.

From a decision, **What happened since?** checks later eligible notes. Review and edit the source-linked outcome before recording it. You can also record outcomes manually, change review settings, or edit the original using the ordinary note editor. Reviews append separate notes. Moving a decision to Trash leaves those notes in your library. Restore the decision from Trash to see their history again.

A decision remains an ordinary syncable and exportable note. **Private** excludes it from AI and network plugins. Space access still applies. A decision started from a private note inherits its privacy. Private notes are never sent to Note assistance. On Android, you can write a decision offline and sync it when you reconnect. Reviewing decisions and asking for assistance require a connection.

## Smart tag suggestions

**Label suggestions** runs after a note is saved when a chat model is available. It proposes at most three labels, including at most one new label. In its settings, choose **Ask first** or **Automatic**. Automatic adds existing labels that meet the minimum confidence (default `0.9`, configurable from `0.7` to `1.0`). New labels remain available to add with a tap. The upgrade preserves the previous automatic-label setting. Fresh installations start on Ask first.

The space owner can choose the mode on web or Android. Automatic applies only to the owner’s eligible notes. Title and summary and Link enrichment can add a heading to a new or edited note that lacks one. Voice memos can append a transcript when the note contains only verified links to recordings captured for that note. Captions, pasted recording links and older uploads go to review. Title backfill and dictated-text rewrites also remain under review.

Open the note to see what changed and choose **Undo** while the change is reversible. Undoing an automatic label also teaches the plugin to leave that label off this note. Dismissing the acknowledgement keeps the change. Android can queue Undo offline. If another edit wins before it syncs, open the note’s history to inspect the revisions.

Suggestions use your vocabulary and live examples of how you tagged owner-authored notes, rather than label names alone. Semantic neighbours supply examples when embeddings are available; tagged notes from the vocabulary fill gaps and support chat-only installations. The plugin reads the most recent 60 of its labeling decisions and uses at most six accepted/dismissed feedback items as contextual evidence. A rejection on the current note remains an exclusion; a rejection on another note is not a universal ban. This is bounded context selection, not a globally trained personal model or a review of the entire library.

At most four past usage examples and six past notes in total enter a call. The gateway rereads their current content and bounds the target to 8,000 characters and each past note to 2,000, within a shared 20,000-character note-text budget. Past examples exclude private, trashed, machine-written, agent and external notes; current visibility and revisions are checked again before suggestions or automatic applications are committed. Note text reaches the configured chat profile through the gateway's data fences. Private and machine-written target notes are skipped, as are notes shorter than three words.

Use **Suggest labels** in a note's actions to run labeling now, including when the text has not changed. It retains the owner's confidence setting, existing-label-only automatic acceptance and remembered refusals. Saved labels remain ordinary note text and history; there is no separate tag-training database.

Neighbour lookup is optional: while an embedding index is preparing or its provider is unavailable, label suggestions can still use the current vocabulary and tagged examples through the chat model. Invalid vector output and privacy refusals still fail closed. An outage on a profile shared by chat and embeddings may pause both capabilities until its backoff expires.

## Link notes and review text changes

Open **Link to note** from a saved note’s actions, or use the web command palette. Choose a recent note or type to search. Titles, excerpts and dates help distinguish similar notes. **Insert link** appends the link and returns you to the source. Spunto checks both notes again before saving. Links to private destinations use a generic caption. Inserting the same link again leaves one copy. Older clients and API callers can still create a proposal with `target_id` against the updated server. Current Android clients ask you to update the server if it cannot recheck link privacy.

**Tidy text** returns a comparison focused on changed lines with a small amount of surrounding context. **Apply changes** accepts the full proposed body at its original note version. Long-line results direct you to Review for the full comparison. Labels, links and meaning remain guarded; running Tidy never silently edits the note.

## Translate a note

Enable **Translate** in **Settings → Plugins** with a chat model available. Open **Translate** from the saved note's tools on web or Android. Pick a source language or **Automatic detection**, then choose English, Italian, Spanish, French or German as the target. On the first use, the target starts in the app's language. Later openings start with your last successful choices in this space, including on another signed-in device.

**Translate** sends the eligible note to the configured chat model and shows a preview. Use **Change languages** to try another pair, or **Save as note** to create a linked machine-written note. Saving checks that the source still matches the translated revision and leaves the original intact. Private, machine-written and trashed notes are ineligible.

## Ask your notes

Open **Ask your notes** with the speech-bubble button in the **All notes** header. The chat can recall facts from your notes, help you brainstorm or reason through an idea, and follow the thread as you ask more. It cites the notes it uses and says when it cannot find a personal detail. Turn on **Only from notes** for a reply limited to note evidence. In **Collections**, **Discuss this collection** starts a chat whose note evidence is limited to eligible linked notes.

Expand **Sources** to see the cited passages and open a note. **Save as note** keeps a specific answer, including a brainstorming reply, as a generated note. Proposed note changes still require your review and confirmation. Chats are temporary and use the configured models. Choose **New conversation** to clear the thread. See the [Ask conversation decision](decisions/2026-11-20-ask-conversation.md) for the evidence and compatibility rules.

## Model choices, waiting states and recovery

The space owner can choose chat, embedding, vision and transcription models in **Settings → AI** on the web or **Settings → AI models** on a paired Android device. Provider URLs, credentials and request limits remain environment settings. Saved space choices override environment defaults. Select **Server default** for a capability and then **Save models** to reset it. On the web, **Use server defaults** resets all four choices when saved. A plugin's explicit profile route still takes priority over the default binding, so check that route when a plugin appears to use another profile. See [AI operations](operations.md#ai-profiles-and-index-recovery).

A Waiting plugin names the missing capability, attachment support or setup requirement. A failed connection check includes its safe operator hint. Command failures distinguish invalid model answers, unavailable indexes, credentials, missing models, timeouts and provider limits while retaining stable API error codes. Server plugin warnings include the plugin, operation, exception class and a database SQLSTATE when available; exception messages, note text, provider response bodies and credentials are omitted.

After repairing a provider or upgrading the server, use the failed plugin card's **Retry** action to re-enable it. The supported API equivalent is `POST /api/v1/plugins/{id}/enable` with the current catalog’s `permissions` and `review_token`, authenticated as an owner session or device; cookie requests also need the matching Origin. This resets the circuit counter and retries retained dead work without deleting plugin data or suggestions. A restart alone preserves a Failed state. Do not edit lifecycle rows directly.

## Periodic tag curation

Enable **Label gardener** with chat and embedding profiles available. Its settings choose the weekly day and time, initially Sunday at `18:00` in the instance's time zone. Label gardener runs automatically while enabled and ready. In its plugin settings on web or Android, **Review labels** starts an immediate pass. The result summarizes the pass and links to **Review**, where you can inspect and decide each proposal. Scheduled and manual runs share the same limit: at most three pending proposals and three proposals created per week. Dismissing a proposal does not grant another weekly slot, and a refused change is not offered again.

Each pass samples up to 500 recent eligible non-private, non-machine notes and up to 50 top labels from a vocabulary limited to 500 labels. It supplies bounded labeled and unlabeled evidence, with full evidence notes no longer than 20,000 characters each and a combined 50,000-character note-text budget. The command reports its sample coverage. This is not a full taxonomy audit: absence from a sample does not prove a tag is unused, and sampled note-creation dates are not a history of when tags were added.

The gardener can propose a clearer new name, merge a tag into an existing tag, remove a misleading or redundant tag, or add a new tag to a cluster of two to ten supplied unlabeled notes. Every cleanup and cluster proposal goes to the shared **Review** screen; none applies automatically. Review the reason and affected-note count before applying. Removing a tag removes its parsed tag occurrences, not the notes, and accepted changes use ordinary note revision history.

Global tag changes are rewritten by the server. Each Review card is titled with the change itself (`#old → #new`, **Remove #old**, **Add #new**). A rename or removal can be applied from web **Review** or from the Android **Review** queue (opened from the plugin screen and manual result): Android shows how many notes will change, needs a connection to count them, and queues the decision so the server applies it on sync. A new label for a cluster of unlabeled notes still needs an owner web session, so Android offers **Open web Review** for it. Only one proposal per label waits in Review at a time, and reasons follow the app language, or the notes' predominant language for the weekly run.

## Translation defaults

Open **Settings → Plugins → Translate → Translation defaults** on web or Android to choose the default source and target languages. The source can be detected automatically. The preferences belong to your account and are also updated when you choose languages and generate a translation preview.

## Additive Host API 1.0 helpers

`ctx.notes.stats(machine=False)` returns metadata counts in one read snapshot without loading note bodies. It requires `notes.read`, rechecks the plugin generation after the read and respects the caller's private/external visibility and workspace scope. Machine-written notes are excluded by default; `machine=True` is unavailable to AI plugins, matching `query`. The result contains `saved`, `active`, `archived`, `pinned`, `unlabeled`, `open_tasks` and `created_30_days`. Saved and recent counts include archived notes; pinned, unlabeled and open-task counts cover active notes only. Trash is always excluded. The 30-day interval includes both endpoints, ends at the host clock and excludes future-created notes. This additive helper uses Host API 1.0 and does not change the output vocabulary or database schema.

`ctx.storage.records.compare_and_set(collection, id, expected_data, data, *, note_id=None, key=None)` replaces a record only when its current JSON matches `expected_data`; `None` requires an absent record. `compare_and_delete(collection, id, expected_data)` deletes only a matching existing record. Both return a boolean and perform the comparison and write in one transaction. JSON object key order does not affect equality. `records.list(..., after=id)` adds an exclusive cursor to the existing ascending record-ID order. These calls retain plugin namespaces, generation/write-scope checks and the 64 KiB value limit; plugins still run no SQL.

A manual plugin may declare `creates = "owner"`. Its notes carry `origin=owner`, `machine=false` and the plugin source, and creation is restricted to explicit commands from an owner session or device. This mode rejects AI permissions, `notes.update_own`, unattended creation and importer/source/initial-flag overrides; `private` remains an explicit boolean. Pass `source_versions={note_id: version}` when deriving a note from selected sources: the host checks visibility and versions atomically with creation and refuses a public result if any source is private. Later changes to owner-authored notes use ordinary owner edits or reviewed suggestions, never a plugin's `update_own` shortcut.

## Thinking desk

Enable **Thinking desk** in **Settings → Plugins**, then open it from navigation. The web command palette also opens the page. The first visit offers two ways to start. On later visits, choose a saved desk by title or select **New desk**.

- **Trace an idea** puts selected notes in creation order. Connect two notes to record whether one builds on, challenges or replaces the other. You can also write a reflection.
- **Combine notes** brings together two to five notes from different subjects. Choose the notes, then use the prompts to write a new idea in your own words.

Name the desk and choose notes from recent results or search. The saved list puts the most recently edited desk first. Use **Save as private note** to keep a separate note with your work and links to the originals. Review changed notes or remove unavailable ones before creating a new copy. Desks use a connection. Saved notes can sync to Android for offline reading. See the [Thinking desk contract and acceptance steps](decisions/2026-10-31-thinking-desk.md).

## Library stats

Enable **Library stats** in **Settings → Plugins**, then choose **Library stats** in the main navigation on web or in the **All notes** navigation picker on Android. The summary opens over your current view and needs a connection. The plugin stays off by default and requires only read access to notes. Under the existing hosted plugin-command policy, the space owner runs commands; an individual-note grant never opens another library's statistics.

The summary shows saved, active and archived notes; captures in the last 30 days; active notes without labels; active pinned notes; and open tasks in active notes. Counts cover accessible private, imported and machine-written notes in the selected space. Trash is excluded, and future timestamps do not inflate recent captures. Viewing the summary does not change notes or store a stats history. It uses existing note metadata, with no tracking, background jobs, model calls or external requests. Android does not estimate a whole-server count from a potentially incomplete replica. Copying or saving a result remains an explicit action in the shared result sheet.

## Capture operations and webhook replay

Owner sessions can read `GET /api/v1/plugins/{id}/operations` for `email-in`,
`telegram` and `webhooks`. Inbound operations expose the blocked item's opaque
source ID and stable reason, last successful capture, pause reason and next retry
(epoch milliseconds). A `creation_daily_limit` pause retains the checkpoint;
restarting does not reset the daily creation allowance. The ordinary poll is one
minute; budget retries are hourly. Status also includes `capture_progress`.

To resolve an unsupported/oversized inbound item, review its ID/reason, then send
`POST /api/v1/plugins/{id}/capture-review` with `{"id":"<reviewed-id>","action":"skip"}`
or `"retry"`. Skip is explicit and durable; the next poll advances only that
reviewed source item, allowing later text to arrive. Retry retains its checkpoint.
A stale ID returns 409 and must be reread. No raw message, sender address or media
is retained in this review metadata. Source inbox contents are never edited.

Webhook operations expose up to 100 recent delivery outcomes with stable event
ID, destination host, status family, next retry and terminal status. They contain
no note text, downstream response or authorization token. To retry a failed event,
send `POST /api/v1/plugins/webhooks/replay` with `{"event_id":"<reviewed-event-id>"}`.
The server reevaluates current note version/privacy and configured destination;
an ineligible source/destination returns 409. A previously successful event is
never resent by replay. Receivers must still deduplicate the stable event ID:
a downstream success followed by a lost network response remains at-least-once.

## Reviewed operator package identity

Operator catalog entries include installed version, `package_digest` and optional
`pinned_digest`. The SHA-256 covers regular non-hidden package files (including
Python and manifest), excluding bytecode/caches; symlinks are rejected. An in-place
content update changes the review token and pauses activation until the owner
reviews it through the existing permission review flow. The namespaced loader
separates changed folder packages in the process import cache.

For an explicit operator pin, write the approved digest plus newline to
`.spunto-pin.sha256` inside that package folder before rollout. It is excluded
from its own digest. Discovery fails closed when content differs. Restore the
reviewed package bytes and pin together for rollback. Installed packages should
carry their pin as operator-managed deployment content. This records trusted-code
provenance and does not sandbox a plugin; it does not permit runtime API upload or
installation of untrusted Python.
