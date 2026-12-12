# Long-offline synchronization retention

Deletion tombstones remain available indefinitely. Devices retain their sync push results while paired. A phone
may reconnect after a long offline period or retry a write whose acknowledgement
was lost; it must still learn a deletion and receive the same conflict/create
outcome without repeating the side effect. Browser edits, MCP appends and daily entries use separate receipts with 30-day cleanup. Decision-journal receipts remain durable.
After a device is revoked, its operation receipts become eligible for the same 30-day cleanup as other credentials. The age is measured from the original operation.

This compatible policy requires no database schema migration: existing retained
rows immediately receive the longer lifetime. Old versions may already have
removed tombstones after 180 days or device receipts after 30 days. An upgrade
cannot recreate that evidence from absence, and deliberately does not invent
receipts or restore deleted notes. Recover a known historical inconsistency from
an independently verified backup/export before resetting the affected replica;
keep unsent drafts and local media separately throughout recovery.

The storage tradeoff is growth proportional to historical deletions and device
operations. Tombstones contain deletion identities, sequence numbers and times;
current receipt payloads include the original serialized result, including note
bodies. These results can outlive a note's permanent deletion while the device
remains paired, and backups contain them too. Revoking the device makes its
old receipts eligible for ordinary cleanup.

A payload-free outcome cannot always reconstruct the original successful reply:
a note or conflict copy may have changed, become archived, or been deleted.
Hydrating the current body as an older version would assert a false ancestor.
Legacy Android clients also need the conflict note payload to establish the
local copy before a later pull. Compact outcomes therefore need an explicit
refresh/capability protocol with visible recovery for unavailable targets before
full bodies can safely expire. This change keeps that protocol boundary intact;
no approximate body is substituted. A future bounded deletion policy likewise
needs an authoritative replica replacement protocol before pruning tombstones.
