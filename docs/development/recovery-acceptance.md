# Recovery and composed acceptance

These commands run disposable synthetic checks. Production recovery, offsite
backups and physical-phone checks require separate evidence. Run from the repository root with an already built
image. Each fixture owns random container/volume names and only accepts a fresh
instance; do not adapt it to production storage.

```sh
server/.venv/bin/python scripts/recovery-fixture.py spunto:ci --output /tmp/recovery.json
server/.venv/bin/python scripts/check-real-rollback.py spunto:ci -- \
  android/gradlew -p android :data:sync:testDebugUnitTest --tests '*RealRollbackIntegrationTest'
server/.venv/bin/python scripts/check-hosted-browser.py spunto:ci
```

Run the rollback check with a local Android SDK and Java 21. The runner requires
one successful snapshot followed by one successful restore, even when Gradle
reports success. The fresh-volume drill uses port 18085. The rollback drill
uses 18087 and 18088 by default.

The SQLite drill records the actual local image ID, schema, attachment SHA-256,
required configuration and elapsed time. It copies only snapshot/checksum and
attachment recovery artifacts, removes original storage, restores into a fresh
volume and checks note revision, search and downloaded media bytes. It uses no
operator-installed packages; deployments with these packages must separately
record and restore their reviewed digests and protected configuration.

For current-source local diagnosis without Docker startup latency, use
`check-real-rollback.py --native --port 18101 unused-native -- <Gradle command>`.
This invokes the real CLI against a fresh temporary data directory and performs
the same stop/restore/restart sequence. It does not certify the packaged image.

The native rollback runner retains a file-backed Room replica with acknowledged
post-backup work, queued edits/media and an unsaved draft. A loopback-only fixture
controller performs a real CLI backup/restore at the same server address. The
phone signs in again while retaining its replica, then must converge without
duplicate notes or lost pending work. The separate test is skipped unless this
controller is supplied. CI explicitly invokes it with the controller.

The hosted browser checks require the migrated disposable PostgreSQL database,
the runtime and identity test URLs created in CI, installed web dependencies
and Chromium. Use `SPUNTO_HOSTED_BROWSER=1 scripts/check-ci postgres` to run the
local registration and sharing scenario, including overlapping edits in two
browser sessions. The separate `check-hosted-browser.py` run also needs Linux
Docker host networking and available loopback ports 18081 and 18082. It connects a packaged application to real restricted roles
and a loopback synthetic OIDC provider. No browser API responses are intercepted.
Its two accounts sign in, switch spaces, grant/edit/revoke access and reload.
The provider exists only in this fixture. A real identity provider requires a separate check.

Full hosted recovery additionally requires an operator database backup including
public identity, membership, credential locators and grants; workspace snapshots
alone cannot provide it. Pair that backup with attachment/workspace files,
reviewed package digests and protected configuration. Restore into an isolated
PostgreSQL cluster with source volumes disconnected, reconcile deletion receipts
before releasing quarantine, and verify two accounts, roles, grants, revisions,
search and authenticated image/audio downloads. Record the image/schema/PG major,
backup age, table counts, file hashes and recovery duration. This operator drill
and offsite restore remain open until their actual run supplies evidence.

Workflow contract tests check the planned source tree and job dependencies.
To test failure handling in a disposable Actions run, fail the candidate check
and verify the image, tag and APK publication jobs stay skipped.
