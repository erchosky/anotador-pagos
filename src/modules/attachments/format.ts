import { formatNumber } from '@/shared/money';

/**
 * "12 KB", "1,4 MB". Pure, so both the OWNER's client-side panel and the
 * CLIENT's server-rendered receipt list can use it: a function exported from a
 * `'use client'` module cannot be called from a Server Component.
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${formatNumber(bytes / (1024 * 1024), 1)} MB`;
}
