/**
 * Integration/RLS test bootstrap.
 *
 * Runs the real migrations against a real PostgreSQL 16 (no Docker on this
 * machine — see INFRASTRUCTURE.md §2) and exposes a pool per test file.
 */

import { beforeAll, afterAll } from 'vitest';
import { config } from 'dotenv';
import { closePool, resetSchemaOnce } from '../helpers/db';

config({ path: '.env.local', quiet: true });
config({ path: '.env', quiet: true });

beforeAll(async () => {
  await resetSchemaOnce();
}, 120_000);

afterAll(async () => {
  await closePool();
});
