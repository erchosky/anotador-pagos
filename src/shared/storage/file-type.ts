/**
 * File type validation.
 *
 * The declared MIME type is attacker-controlled, so it is only ever used as a
 * hint: the real check reads the file's magic bytes (STORAGE_POLICY.md
 * §Validation on upload).
 */

export interface AllowedType {
  mime: string;
  extension: string;
  kind: 'IMAGE' | 'DOCUMENT';
  /** Byte signature at `offset`; `null` bytes match anything. */
  signature: Array<number | null>;
  offset: number;
}

export const ALLOWED_TYPES: AllowedType[] = [
  { mime: 'image/png', extension: 'png', kind: 'IMAGE', offset: 0, signature: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: 'image/jpeg', extension: 'jpg', kind: 'IMAGE', offset: 0, signature: [0xff, 0xd8, 0xff] },
  // "RIFF????WEBP"
  { mime: 'image/webp', extension: 'webp', kind: 'IMAGE', offset: 0, signature: [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50] },
  { mime: 'application/pdf', extension: 'pdf', kind: 'DOCUMENT', offset: 0, signature: [0x25, 0x50, 0x44, 0x46, 0x2d] },
];

function matches(bytes: Uint8Array, type: AllowedType): boolean {
  if (bytes.length < type.offset + type.signature.length) return false;
  return type.signature.every((byte, index) => byte === null || bytes[type.offset + index] === byte);
}

/** The real type of the content, or null when it is not one we accept. */
export function detectFileType(bytes: Uint8Array): AllowedType | null {
  return ALLOWED_TYPES.find((type) => matches(bytes, type)) ?? null;
}

export interface FileValidationResult {
  ok: boolean;
  type?: AllowedType;
  error?: string;
}

/** Aliases some browsers and cameras still declare for a JPEG. */
const MIME_ALIASES: Record<string, string> = { 'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg' };

function canonicalMime(mime: string): string {
  const normalised = mime.trim().toLowerCase();
  return MIME_ALIASES[normalised] ?? normalised;
}

/**
 * Accepts the file only when the content, the declared type and the extension
 * all agree, and the size is within the limit.
 */
export function validateUpload(options: {
  bytes: Uint8Array;
  declaredMime: string;
  filename: string;
  maxBytes: number;
}): FileValidationResult {
  if (options.bytes.length === 0) {
    return { ok: false, error: 'El archivo está vacío.' };
  }
  if (options.bytes.length > options.maxBytes) {
    const megabytes = Math.floor(options.maxBytes / (1024 * 1024));
    return { ok: false, error: `El archivo supera el máximo de ${megabytes} MB.` };
  }

  const detected = detectFileType(options.bytes);
  if (!detected) {
    return { ok: false, error: 'Ese tipo de archivo no está permitido. Usa PNG, JPEG, WEBP o PDF.' };
  }
  if (detected.mime !== canonicalMime(options.declaredMime)) {
    return { ok: false, error: 'El contenido del archivo no coincide con su tipo.' };
  }

  const extension = options.filename.split('.').pop()?.toLowerCase() ?? '';
  const acceptable = detected.mime === 'image/jpeg' ? ['jpg', 'jpeg'] : [detected.extension];
  if (!acceptable.includes(extension)) {
    return { ok: false, error: 'La extensión del archivo no coincide con su contenido.' };
  }

  return { ok: true, type: detected };
}

/**
 * A readable name kept only as metadata — the storage path is built from UUIDs,
 * so this never reaches the filesystem (STORAGE_POLICY.md §Paths). It is
 * sanitised anyway because it ends up in a Content-Disposition header and on
 * screen.
 */
export function safeFilename(filename: string): string {
  const cleaned = filename
    .normalize('NFKD')
    .replace(/[^\w.\- ]+/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

  return cleaned || 'archivo';
}
