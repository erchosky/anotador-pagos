import { describe, expect, it, vi } from 'vitest';

/**
 * Safari has no WebP encoder: `canvas.toBlob(cb, 'image/webp')` hands back a
 * PNG. The file we upload must say so, or the server's magic-byte check
 * refuses every photo sent from an iPhone (final QA finding).
 */
describe('processImage on a browser without WebP', () => {
  it('labels the converted file with the type the browser actually produced', async () => {
    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 40, height: 30, close: () => undefined })));
    URL.createObjectURL = () => 'blob:preview';
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => ({ drawImage: () => undefined })) as unknown as typeof original;
    HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback) {
      callback(png);
    };

    const { processImage } = await import('./image-processing');
    const result = await processImage(new File([png], 'foto.png', { type: 'image/png' }));

    expect(result.file.type).toBe('image/png');
    expect(result.file.name).toBe('imagen.png');
    expect(result.thumbnail?.type).toBe('image/png');
    expect(result.thumbnail?.name).toBe('miniatura.png');
    HTMLCanvasElement.prototype.getContext = original;
    vi.unstubAllGlobals();
  });
});
