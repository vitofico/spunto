# Portable transfer parts

For an operator moving a large library, first download a complete portable ZIP.
The following command splits it without opening either database.

```sh
spunto transfer full-export.zip /tmp/spunto-parts --part-notes 1000
```

The output directory must be empty. `transfer.json` is published after all ZIP
parts are complete. Each ZIP retains ordinary Spunto Markdown identities and
flags, copies its local asset dependencies, and fits the existing 20 MB archive,
64 MB expanded and 10,000-note bounds. A single note and its dependencies that
cannot fit those bounds is rejected explicitly. Incomplete source exports are
rejected. Relative cross-part note links become stable `/n/{id}` references.

Copy the entire directory to the destination and stop its SQLite service. Preview the operation before running the import.

```sh
spunto plugins run markdown-import --parts --path /tmp/spunto-parts --dry-run
spunto plugins run markdown-import --parts --path /tmp/spunto-parts
```

Hosted operators additionally supply the exact `--user-id` and `--workspace-id`,
using the existing scoped operator gate. Preflight checks every part checksum,
format, note identity/count and destination upload limit before creating notes.
Repeat the same import command after interruption. Durable part receipts skip
completed parts; per-note import receipts protect an interrupted part and retain
owner edits. Keep every part until completion. Intermediate cross-part links may
refer to a note whose later part has not yet arrived.

The preview download includes at most 500 per-file outcomes and 48 KB of file
information, with `files_truncated` when capped. This preserves the plugin's
64 KB persisted-value bound. Problems currently identify missing local links;
Evernote unsupported-resource counts may not have per-file detail.

# Retrieval and scale validation

`server/tests/fixtures/retrieval-benchmark-v1.json` is a versioned synthetic
five-language corpus with current/stale evidence and unanswerable questions.
Passage tests measure exact lexical passage recall and source freshness. They do
not measure a real model's unsupported claims, abstention rate or citation quality;
those require running and reviewing provider outputs against this oracle.

Related-note workload tests cover 1 and 12 seed chunks against 10 and 100 notes,
counting exact nearest queries. The production default retains all seed chunks.
No representative-chunk cap or approximate index is enabled without measured
recall parity. Hosted exact scoped retrieval filters labels and collection IDs
before distance ranking, while final evidence checks still reload sources.
