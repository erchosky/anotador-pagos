# V1 — final status (2026-09-17)

```
Product:                        CLOSED
Commit:                         see the tag v1.0.0 (main)
Schema version:                 v1.0-2026-09-16 (app.schema_version(), production and baseline)

P0:                             0
P1:                             0

Unit:                           PASS  (197)
Integration:                    PASS  (269, baseline; also green on the legacy chain)
RLS:                            PASS  (154, both paths)
E2E:                            PASS  (142 passed, 4 skipped by design, 0 failed)
Build:                          PASS
Lint / typecheck:               PASS
Audit:                          2 accepted (sharp: optimiser off; js-yaml: dev only)

Legacy DB (52 migrations):      PASS  (builds; suites green)
Canonical baseline (11 files):  PASS  (builds; suites green; CI job)
Schema comparison:              PASS  (0 differences, table/column/function grants included)
Golden financial equivalence:   PASS  (byte-identical: legacy@0051, legacy@0052, baseline)
Backup/restore:                 PASS  (drill with real bytes; legacy-format backup onto baseline)

Production database:            PASS  (0051 + 0052 applied; data unchanged; preflight queries green)
Production deploy:              PASS  (Vercel anotador-pagos-v3, Ready; DATABASE_SSL_CA set; TLS verified)
Production smoke (HTTP):        PASS  (login page, redirects, 404 on dormant routes, 401 on private APIs, headers)
Production smoke (RPC):         PASS  (option B end to end, refund → request revoked → signature refused,
                                       financial state identical before/after a signature; all rolled back)
OWNER smoke (browser, real):    NOT RUN by this session — no credentials; wrong-password login exercised the
                                pool over verified TLS end to end. Walk-through left to the OWNER.
CLIENT smoke (browser, real):   NOT RUN by this session — same reason; CLIENT isolation verified at the RPC
                                level in production and in the browser on the local build.
```

Decisions that define V1: two fixed accounts; the OWNER records money that
has already arrived; a confirmation is optional evidence that never moves
money and dies with the money it describes; invitations and payment
proposals are out — not dormant any more, gone. Everything else is
documented in docs/PROJECT_STATUS.md and docs/FINAL_V1_AUDIT.md.

Remaining, none blocking:

| Item | Class |
|---|---|
| Cross-check the CA fingerprint against the Supabase dashboard once | ACCEPTED (one-time check) |
| `VAPID_*` in production to enable Web Push | V1.1 (env only) |
| Leaked-password protection in Supabase Auth | ACCEPTED (dashboard setting) |
| Streaming exports for very large workspaces | FUTURE |
| WebKit-only E2E navigation stall | ACCEPTED (driver, not product) |

V1 CERRADA.
