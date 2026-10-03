import { sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveInside } from './safe-path';

const ROOT = '/srv/app/.uploads';

describe('resolveInside', () => {
  it('accepts a plain relative path under the root', () => {
    expect(resolveInside(ROOT, 'attachments/ws/a/b.png')).toBe(`${ROOT}${sep}attachments/ws/a/b.png`.split('/').join(sep));
  });

  it('refuses traversal, absolute paths, encodings and separators', () => {
    for (const bad of [
      '../secret',
      'a/../../secret',
      'a/./b',
      '/etc/passwd',
      '..',
      'a%2e%2e/b',
      '%2e%2e%2fsecret',
      'a\\..\\b',
      'a\0b',
      '',
    ]) {
      expect(resolveInside(ROOT, bad), bad).toBeNull();
    }
  });

  it('refuses a prefix collision such as ROOT_leak', () => {
    // `/srv/app/.uploads_leak/x` starts with `/srv/app/.uploads` — that was the hole.
    expect(resolveInside('/srv/app/.uploads', '../.uploads_leak/x')).toBeNull();
  });

  it('never returns the root itself', () => {
    expect(resolveInside(ROOT, '.')).toBeNull();
  });
});
