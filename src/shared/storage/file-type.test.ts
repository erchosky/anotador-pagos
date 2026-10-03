import { describe, expect, it } from 'vitest';
import { detectFileType, safeFilename, validateUpload } from './file-type';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
const HTML = new Uint8Array([0x3c, 0x21, 0x44, 0x4f, 0x43, 0x54, 0x59, 0x50, 0x45]);

describe('detectFileType', () => {
  it('recognises the formats we accept by their magic bytes', () => {
    expect(detectFileType(PNG)?.mime).toBe('image/png');
    expect(detectFileType(JPEG)?.mime).toBe('image/jpeg');
    expect(detectFileType(WEBP)?.mime).toBe('image/webp');
    expect(detectFileType(PDF)?.mime).toBe('application/pdf');
  });

  it('rejects anything else, including HTML pretending to be an image', () => {
    expect(detectFileType(HTML)).toBeNull();
    expect(detectFileType(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe('validateUpload', () => {
  const maxBytes = 10 * 1024 * 1024;

  it('accepts a coherent file', () => {
    expect(validateUpload({ bytes: PNG, declaredMime: 'image/png', filename: 'foto.png', maxBytes })).toMatchObject({
      ok: true,
    });
    expect(validateUpload({ bytes: JPEG, declaredMime: 'image/jpeg', filename: 'foto.jpeg', maxBytes })).toMatchObject(
      { ok: true },
    );
  });

  it('accepts a JPEG a browser or camera declares as image/jpg or image/pjpeg', () => {
    for (const declaredMime of ['image/jpg', 'image/pjpeg', 'IMAGE/JPEG']) {
      expect(validateUpload({ bytes: JPEG, declaredMime, filename: 'IMG_0001.JPG', maxBytes }), declaredMime).toMatchObject({ ok: true });
    }
    // The alias is only for JPEG: a PNG is still not a JPEG.
    expect(validateUpload({ bytes: PNG, declaredMime: 'image/jpg', filename: 'foto.png', maxBytes }).ok).toBe(false);
  });

  it('refuses content that lies about its type', () => {
    // An HTML file renamed to .png and declared as an image.
    const result = validateUpload({ bytes: HTML, declaredMime: 'image/png', filename: 'exploit.png', maxBytes });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no está permitido/);
  });

  it('refuses a real image declared as something else', () => {
    const result = validateUpload({ bytes: PNG, declaredMime: 'application/pdf', filename: 'foto.pdf', maxBytes });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no coincide con su tipo/);
  });

  it('refuses a mismatched extension', () => {
    const result = validateUpload({ bytes: PDF, declaredMime: 'application/pdf', filename: 'documento.png', maxBytes });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/extensión/);
  });

  it('refuses an empty or oversized file', () => {
    expect(validateUpload({ bytes: new Uint8Array(), declaredMime: 'image/png', filename: 'a.png', maxBytes }).ok).toBe(
      false,
    );

    const big = new Uint8Array(11);
    big.set(PNG.slice(0, 8));
    const result = validateUpload({ bytes: big, declaredMime: 'image/png', filename: 'a.png', maxBytes: 10 });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/supera el máximo/);
  });
});

describe('safeFilename', () => {
  it('keeps something readable and drops anything dangerous', () => {
    expect(safeFilename('Captura de pantalla.png')).toBe('Captura de pantalla.png');
    // Path separators disappear and the leading dots are collapsed away.
    expect(safeFilename('../../etc/passwd')).toBe('etcpasswd');
    expect(safeFilename('foto..png')).toBe('foto.png');
    expect(safeFilename('')).toBe('archivo');
  });
});
