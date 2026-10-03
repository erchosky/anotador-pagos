# EXPORTS

All exports are generated server-side, on request, and streamed straight to the
browser as a download. Every export re-applies the permission projection of the
requesting role — a CLIENT export is built only from `client_*` views.

**Why not stored files.** The original plan put each export in a private bucket
behind a signed URL, with reuse of identical recent requests. At this data size
a report takes tens of milliseconds to build, so storing it would buy nothing
and cost a bucket, a purge job, a signed-URL path and a class of stale-file
bugs. What survives from that plan is the part that matters: rate limiting, and
a row in `exports` recording what was produced, by whom and how large, so
downloads are auditable. The `storage_path` column stays empty and unused until
there is a real reason to fill it.

## Formats

| Export | Audience | Library | Contents |
|---|---|---|---|
| **Monthly professional PDF** | OWNER + CLIENT | `@react-pdf/renderer` | month, weeks, amount due, payments, statuses, work performed, shared images, summary |
| **Private finance PDF** | OWNER only | same | income, expenses, sources, categories, accounts, net — never reachable by CLIENT |
| **XLSX workbook** | OWNER | `exceljs` | sheets: Summary, Income, Expenses, Payments, Weeks, Accounts, Categories, Sources, Allocations |
| **CSV** | OWNER (per view) | native | current filtered view, UTF-8 **with BOM** + `;` separator so Excel es-ES opens it correctly |
| **ICS** | OWNER (post-V1) | `ics` | billing periods as events |
| **Backup ZIP** | OWNER | `archiver` | `data/*.json`, `csv/*.csv`, `attachments/manifest.json` (path, sha256, size, links) |

## Quality requirements (§114)

XLSX: styled header row (frozen pane + autofilter), column widths set per
content, real `Date` cells with `dd/mm/yyyy` format, money as numbers with
`#.##0,00 €` format (major units in the cell, never text), totals row, one sheet
per domain, es-ES sheet names.

PDF: A4, es-ES typography and number formatting, header with period and
workspace, page numbers, no orphan tables, embedded shared images at reasonable
resolution, deterministic output for the same snapshot (§186 — historical PDFs
are built from the published version snapshot, never from the current draft).

## Rate limiting (§116, §196)

- 5 exports/minute per user, enforced in `rate_limit_counters` before any work
  starts, returning a friendly Spanish message with HTTP 429.
- Exports are plain `GET` downloads, so a double click costs one extra
  generation at most and the rate limit bounds it.

## Who can download what

| Export | OWNER | CLIENT |
|---|---|---|
| `/api/exportar/informe-mensual` | ✅ | ✅ — same file, built from the CLIENT projection |
| `/api/exportar/finanzas` | ✅ | ⛔ 403 |
| `/api/exportar/libro` | ✅ | ⛔ 403 |
| `/api/exportar/csv` | ✅ | ⛔ 403 |
| `/api/exportar/copia` | ✅ | ⛔ 403 |

## Integrity

Exports of historical data are generated from snapshots (`weekly_report_versions`,
`monthly_closures.snapshot`), so re-exporting last August next year produces the
same figures.

## Size limit (FUTURE)

Every export is built in memory — the PDF, the workbook, the CSV and the
backup ZIP — and handed to the response as one buffer. For the V1 dataset
(one agreement, a few hundred weeks and payments over years, receipts of a
few hundred KB) that is tens of megabytes at most, well inside a Vercel
function's memory. It is a known limit, not a bug: a workspace with thousands
of large receipts would need a streaming ZIP (`archiver` already streams; the
route would pipe instead of buffering) and paginated PDF rendering. Deferred
until such a workspace exists; the external audit's «exports OOM» item is
recorded here as FUTURE.
