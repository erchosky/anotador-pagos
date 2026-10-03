# ADR-010 — Draft / publish / withdraw as an explicit state machine

**Status:** accepted · 2026-08-26

## Context
Publication controls what another person sees; it must be deliberate,
reversible in visibility but not in history, and safe against concurrent edits
(§54–§62).

## Decision
```
draft (always OWNER-only)
  ── Publicar semana ──▶ version v1 PUBLISHED   → notify CLIENT
  ── Publicar cambios ─▶ version v2 PUBLISHED, v1 SUPERSEDED
  ── Retirar ──────────▶ current version WITHDRAWN (CLIENT loses access)
```
At most one `PUBLISHED` version per report (partial unique index). Withdrawal
records actor, timestamp and optional reason. "Vista previa como CLIENT" renders
the CLIENT projection of the *draft* before publishing, and the global "Ver como
CLIENT" renders the real projection. Every transition writes an audit event and,
where relevant, a notification.

## Consequences
The CLIENT never sees half-finished work, the OWNER can always take something
back without deleting it, and the publication log explains what happened when.
