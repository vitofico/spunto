# Server type diagnostic ratchet

The complete `ty check src tests` remains advisory while its existing backlog is
resolved. `scripts/check-ci server` additionally rejects new diagnostics in the
sync and store boundary: `api/sync.py`, `store/db.py`, `store/postgres.py`,
`store/sqlite_import.py`, and the new clean `store/events.py` module.

`server/ty-baseline.json` was generated using the pinned checker against the
unchanged d333762 source, using the same installed dependency environment. Its
35 diagnostics cover nullable source/row access, dynamic adapter state and
context-variable typing, callable compatibility, deprecated context-manager
annotations, and iterable truthiness. They are existing diagnostics, not blanket
rule exclusions. The shared event module has no baseline allowance. Line shifts
alone do not reset this baseline. Newly introduced diagnostics fail the command.

Run `server/.venv/bin/python scripts/check-type-ratchet.py` from the repository
root. Fix diagnostics and remove their baseline entries as modules are cleaned;
expand the explicit checked path list as further boundaries reach the same
standard. Do not refresh the baseline to accept new findings. Changes to the
pinned checker or dependency stubs need a reviewed baseline comparison because
the diagnostic identity format belongs to ty.

To verify enforcement, check a temporary Python file declaring
`synthetic_probe: int = "wrong"`; the script's optional path argument makes this
experiment fail without editing production code. The ordinary clean-boundary
command must pass afterward.
