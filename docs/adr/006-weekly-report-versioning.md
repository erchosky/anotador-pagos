# ADR-006 — Immutable publication snapshots

**Status:** accepted · 2026-08-26

## Context
The CLIENT must keep seeing the last published week while the OWNER edits the
draft (§56), publications must be stable (§184) including their attachments
(§185), and withdrawal must not destroy history (§60/§61).

## Decision
Mutable draft (`weekly_reports` + `weekly_report_blocks`) and immutable
publications (`weekly_report_versions` + `weekly_report_version_blocks`).
Publishing deep-copies the blocks and pins the exact `attachment_version_id` of
each referenced file. Version status is `PUBLISHED → SUPERSEDED | WITHDRAWN`,
enforced by a trigger; version rows are otherwise not updatable.
Draft edits use optimistic concurrency (`expected_version`).

## Consequences
Exports of a historical week reproduce exactly what the CLIENT saw. Storage cost
is a duplicated JSON block set per publication — trivial. Withdrawal removes
CLIENT access without erasing the record.
