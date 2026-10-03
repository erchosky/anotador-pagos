import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@vercel/blob', () => ({ put: vi.fn(), list: vi.fn(), del: vi.fn() }));
vi.mock('@/shared/database', () => ({ withServiceRole: vi.fn() }));
vi.mock('@/shared/storage', () => ({ storage: vi.fn() }));
vi.mock('@/modules/health/jobs', () => ({ recordJobRun: vi.fn() }));
vi.mock('./backup', () => ({ buildBackup: vi.fn() }));

const { backupsToPrune, BACKUPS_KEPT } = await import('./scheduled-backup');

describe('scheduled backup retention', () => {
  it('keeps the newest eight and nothing else', () => {
    const backups = Array.from({ length: 11 }, (_, index) => ({
      pathname: `copias/${index}.zip`,
      uploadedAt: new Date(Date.UTC(2026, 8, 1 + index)).toISOString(),
    }));
    expect(BACKUPS_KEPT).toBe(8);
    expect(backupsToPrune(backups).sort()).toEqual(['copias/0.zip', 'copias/1.zip', 'copias/2.zip']);
  });

  it('prunes nothing while there are fewer than eight', () => {
    expect(backupsToPrune([{ pathname: 'copias/a.zip', uploadedAt: '2026-09-01T00:00:00.000Z' }])).toEqual([]);
  });
});
