# Android local library transfer

An unpaired Android library can be transferred through **Settings → Transfer
phone library** without a server. Export explicitly includes private notes and
unfinished drafts, so its confirmation asks the owner to choose a trusted
location. The archive is readable ZIP, not encrypted. Android account storage,
device tokens, server configuration, plugin settings and authentication keys
are never copied. Android's own backup and phone-to-phone setup transfer skip
all app data, so this archive is the only way a library moves.

The archive contains `library.json` with format `spunto-local-library`, version
`1`, core note metadata, local drafts and revisions, note plugin outputs, image
and recording journals, plus `files/<number>` media entries. Every media entry
has a size and SHA-256 digest. Missing referenced local bytes fail export;
there is no silent partial-success archive. A live recording must finish before
export. Discarded journals and empty capture buffers contain no retained work
and are omitted.

Restore first stages and verifies the entire archive in private temporary
storage. Version, entry names, duplicate entries, lengths, checksums and limits
are checked before the owner confirms the preview. Limits are 50,000 notes,
10,000 media files, 100 MB per media file, 64 MB of manifest data, and 1 GB of
uncompressed archive data. The destination must be empty and have no server
binding. Restore creates new note and media identities, rewrites internal links
and queues ordinary note-create operations; it never reuses the source's server
revisions, credentials or opaque pending server commands. Existing content is
never merged or overwritten by this flow. Recording uploads remain paused until
the destination enables the recording plugin. Local timestamps, privacy and
organization flags, drafts, history and media bytes are retained.

The current format transfers the local core library. It does not configure
plugins, restore a server instance, transfer a workspace grant, or fetch remote
media that was never kept on the phone. Server export/import remains a separate
workflow. A failed transfer leaves existing notes intact and reports failure;
the source library remains the recovery copy until the destination is checked.
