/**
 * Is this machine ready to run the app?
 *
 * `pnpm preflight` answers the same question for a *deployment*, by talking to
 * the real services. This one talks to nothing: it reads the environment, the
 * Node version and the files on disk, so it works before any credential exists
 * and its answers are the same ones `/configuracion` shows in the browser.
 *
 *   pnpm check:env
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from 'dotenv';
import { configurationStatus } from '../src/shared/env/env';

config({ path: '.env.local', quiet: true });
config({ path: '.env', quiet: true });

type Outcome = 'PASS' | 'FAIL' | 'WARN';

let failed = false;

function record(outcome: Outcome, name: string, detail: string): void {
  const mark = outcome === 'PASS' ? '✓' : outcome === 'WARN' ? '!' : '✗';
  process.stdout.write(`${mark} ${name.padEnd(32)} ${detail}\n`);
  if (outcome === 'FAIL') failed = true;
}

// --- the machine -----------------------------------------------------------

const major = Number(process.versions.node.split('.')[0]);
record(major >= 22 ? 'PASS' : 'FAIL', 'Node', `${process.versions.node}${major >= 22 ? '' : ' — se necesita 22 o superior'}`);

record(
  existsSync('.env.local') ? 'PASS' : 'WARN',
  '.env.local',
  existsSync('.env.local') ? 'presente' : 'no existe todavía: copia .env.example',
);

const schema = existsSync('supabase/schema')
  ? readdirSync(join(process.cwd(), 'supabase', 'schema')).filter((file) => file.endsWith('.sql'))
  : [];
const forward = existsSync('supabase/migrations')
  ? readdirSync(join(process.cwd(), 'supabase', 'migrations')).filter((file) => file.endsWith('.sql'))
  : [];
record(schema.length ? 'PASS' : 'FAIL', 'Esquema SQL', `${schema.length} archivos canónicos, ${forward.length} migraciones forward`);

// --- the environment -------------------------------------------------------

const status = configurationStatus();
record('PASS', 'Modo', status.mode === 'local' ? 'desarrollo local (ADR-014)' : 'Supabase');

for (const requirement of status.requirements) {
  record(requirement.present ? 'PASS' : 'FAIL', requirement.name, requirement.present ? 'configurada' : 'falta');
}

// --- things that are configured but wrong ----------------------------------

const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (anon && service) {
  record(
    anon === service ? 'FAIL' : 'PASS',
    'Claves distintas',
    anon === service ? 'la clave publicable y la privada son la misma' : 'la clave privada no viaja al navegador',
  );
}

if (process.env.NODE_ENV === 'production') {
  if (process.env.AUTH_PROVIDER === 'local' || process.env.STORAGE_PROVIDER === 'filesystem') {
    record('FAIL', 'Proveedores', 'los sustitutos de desarrollo no pueden usarse en producción');
  }
  if (!process.env.CRON_SECRET) {
    record('WARN', 'CRON_SECRET', 'sin él, la limpieza programada de Storage queda desprotegida');
  }
}

// A secret that reached git is a secret that has to be rotated, not hidden.
if (existsSync('.gitignore')) {
  const ignored = readFileSync('.gitignore', 'utf8');
  const covered = /^\.env/m.test(ignored);
  record(covered ? 'PASS' : 'FAIL', '.gitignore', covered ? 'ignora los archivos .env' : 'no ignora los .env');
}

process.stdout.write(
  failed
    ? '\nFaltan cosas. La aplicación mostrará /configuracion hasta que estén.\n'
    : '\nTodo listo. Arranca con pnpm dev.\n',
);
process.exitCode = failed ? 1 : 0;
