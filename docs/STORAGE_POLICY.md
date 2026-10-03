# STORAGE_POLICY

## Buckets

| Bucket | Public | Content |
|---|---|---|
| `attachments` | no | user uploads (report images, receipts, documents) |
| `thumbnails` | no | generated previews |
| `exports` | no | generated PDF/XLSX/CSV/ICS/backup files |

No public bucket exists. Every read goes through a **signed URL** issued by a
server action that re-checks membership, entity linkage and visibility.
TTL: 60 s for images rendered in a page, 5 min for explicit downloads.

## Paths

```
attachments/{workspace_id}/{entity_type}/{attachment_id}/{version_id}.{ext}
attachments/{workspace_id}/firmas/{uuid}/{uuid}.png
thumbnails/{workspace_id}/{attachment_id}/{version_id}_{size}.webp
exports/{workspace_id}/{export_id}/{filename}
```
All segments are UUIDs — unguessable, and the original filename is never used in
the path (it is stored as metadata only).

## Validation on upload

- Allowed MIME: `image/png`, `image/jpeg`, `image/webp`, `application/pdf`,
  plus a configurable document allowlist.
- Extension must match the MIME type, and the MIME type must match the file's
  magic bytes (declared type is not trusted).
- Max file size: 10 MB (images), 20 MB (PDF) — configurable in `app_settings`.
- Max total workspace storage: 2 GB default, warned at 80 %.
- `sha256`, `size_bytes`, `mime_type`, and image dimensions are recorded
  (integrity only — no "sealing" UX, §123).

## Upload tickets (0048)

See SECURITY.md §4. The short version: no RPC accepts a path, a mime type, a
size or a hash from its caller any more; it accepts the id of a
`storage_uploads` row the server wrote after validating and storing the bytes,
and consumes it in the same transaction as the row it creates.

## Visibility

Default **PRIVATE** (§268). A file becomes readable by the CLIENT only when it
is `SHARED` **and** linked to a published, non-withdrawn weekly report version.
Both conditions are checked in the signed-URL server action and in the
`client_shared_attachments` view.

Sharing a payment receipt with the CLIENT is a property of the **link**
(`attachment_links.shared_with_client`), never of the file: the same file can
be shared on one payment and private on another, and withdrawing a week does
not touch receipts. `attachments.visibility` remains the publication flag
(SHARED while a live publication references the file).

A deleted file sits in the bin (`/ajustes/archivos`) until
`pending_deletion_at`; «Restaurar» brings it back while its object exists.

## Signatures

A confirmation signature is a PNG written to the private `attachments` bucket
under `firmas/`, capped at 512 KB and validated by magic bytes like any other
upload. It is never stored as base64 in a column, never placed in a public
bucket, and never linked to an attachment record the CLIENT gallery can list.

Only the OWNER (from the confirmation page) and the CLIENT who drew it may get a
signed URL for it, and the path is stored on the immutable
`payment_confirmations` row, so it cannot be repointed later. If the RPC fails
after the upload, the server action deletes the object again rather than leaving
an orphan.

## Versioning (§124)

Replacing a shared file never overwrites the object: a new `attachment_versions`
row is created, `attachments.current_version_id` moves, and an
`attachment.shared`/`attachment.replaced` audit event is recorded. Published
report versions keep pointing at the exact version they froze (§185).

## Lifecycle and cleanup (§125, §199)

```
delete/archive requested
   → attachment_versions.pending_deletion_at = now()      (soft, still readable to OWNER)
   → grace period: 30 days (app_settings)
   → daily job: for each row past grace and not referenced by any published
     version → delete the object → set deleted_at → audit storage.purged
```
Orphan handling (§126): uploads are recorded in `attachment_versions` **before**
the object is confirmed; if the DB transaction fails after upload, the server
attempts an immediate delete and, on failure, logs the path. The daily job
(`storage_audit`) then **reports** every object with no matching row — count and
examples on `/salud` — but never deletes one: an object nobody points at might
still be the only copy of something, so removing it is a decision for a person
(audit 2026-09-26; until then this paragraph promised an automatic removal the
job never did).

Nothing is deleted by a database cascade (§280).

## Retention

| Object | Retention |
|---|---|
| attachments referenced by a published version | forever (while the version exists) |
| unreferenced deleted attachments | 30 days grace, then purged |
| exports | 7 days, then purged |
| thumbnails | follow their attachment version |
