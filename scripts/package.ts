/**
 * Builds the deliverable ZIP: the source, and nothing else.
 *
 * The file list comes from git, because `.gitignore` is already the answer to
 * "what is source and what is debris", and keeping a second list beside it
 * means the two drift. They did: a hand-maintained list of excluded directories
 * let `tests/e2e/.auth/` — Playwright's saved session cookies — into an archive
 * that was about to be sent to someone.
 *
 * The check that matters is still the last one: every file is scanned for the
 * actual values in `.env.local` before it goes in, and the archive is not
 * written at all if one is found. A `.gitignore` protects a repository; this
 * protects the file someone is about to email.
 *
 *   pnpm package
 */

import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { ZipArchive } from 'archiver';

const run = promisify(execFile);

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
/** Versioned and dated, so a new archive never overwrites the previous one. */
const NAME = `anotador-pagos-v${version}-${new Date().toLocaleDateString('sv-SE')}`;

/**
 * The fallback, for a copy of the source that is not a git repository. It has
 * to name everything `.gitignore` would have named, so it is the half that can
 * fall behind; `git ls-files` is preferred precisely because it cannot.
 */
const EXCLUDED = new Set([
  'node_modules',
  '.next',
  '.git',
  '.uploads',
  '.auth',
  'test-results',
  'playwright-report',
  'blob-report',
  'deliverables',
  'backups',
  'coverage',
  '.turbo',
  '.vercel',
  '.DS_Store',
]);

function isExcluded(name: string): boolean {
  return (
    EXCLUDED.has(name) ||
    name.endsWith('.tsbuildinfo') ||
    (name.startsWith('.env') && name !== '.env.example')
  );
}

/**
 * Every file git would publish — tracked, plus new files not yet committed
 * that `.gitignore` does not exclude — minus tracked files deleted from the
 * working tree. Null when this is not a git repository.
 */
async function trackedFiles(): Promise<string[] | null> {
  try {
    const list = async (...args: string[]) =>
      (await run('git', ['ls-files', '-z', ...args], { maxBuffer: 32 * 1024 * 1024 })).stdout.split('\0').filter(Boolean);
    const deleted = new Set(await list('--deleted'));
    const paths = (await list('--cached', '--others', '--exclude-standard')).filter((path) => !deleted.has(path));
    return paths.length ? paths : null;
  } catch {
    return null;
  }
}

async function secretsToRefuse(): Promise<string[]> {
  let contents = '';
  try {
    contents = await readFile('.env.local', 'utf8');
  } catch {
    return [];
  }

  return contents
    .split('\n')
    .filter((line) => /^[A-Z0-9_]*(PASSWORD|SECRET|SERVICE_ROLE|TOKEN|KEY)[A-Z0-9_]*\s*=/.test(line))
    .map((line) => line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, ''))
    .filter((value) => value.length >= 16);
}

async function collect(directory: string, secrets: string[], files: Map<string, Buffer>): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (isExcluded(entry.name)) continue;
    const full = join(directory, entry.name);

    if (entry.isDirectory()) {
      await collect(full, secrets, files);
      continue;
    }
    if (!entry.isFile()) continue;

    await take(relative(process.cwd(), full).split('\\').join('/'), secrets, files);
  }
}

/** Reads one file, refusing outright if it carries a live secret. */
async function take(path: string, secrets: string[], files: Map<string, Buffer>): Promise<void> {
  const content = await readFile(path);

  for (const secret of secrets) {
    if (content.includes(secret)) {
      throw new Error(`Se ha encontrado un secreto de .env.local en ${path}. No se ha escrito ningún archivo.`);
    }
  }

  files.set(path, content);
}

async function main(): Promise<void> {
  const secrets = await secretsToRefuse();
  const files = new Map<string, Buffer>();

  const tracked = await trackedFiles();
  if (tracked) {
    for (const path of tracked) await take(path, secrets, files);
  } else {
    process.stdout.write('No es un repositorio git: se recorre el directorio y se excluye a mano.\n');
    await collect(process.cwd(), secrets, files);
  }

  await mkdir('deliverables', { recursive: true });

  const archive = new ZipArchive({ zlib: { level: 9 } });
  const chunks: Buffer[] = [];
  archive.on('data', (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<void>((resolvePromise, reject) => {
    archive.on('end', resolvePromise);
    archive.on('error', reject);
  });

  for (const [path, content] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    archive.append(content, { name: `${NAME}/${path}` });
  }

  await archive.finalize();
  await finished;

  const bytes = Buffer.concat(chunks);
  const filename = `${NAME}.zip`;
  const digest = createHash('sha256').update(bytes).digest('hex');

  await writeFile(join('deliverables', filename), bytes);
  await writeFile(join('deliverables', `${filename}.sha256`), `${digest}  ${filename}\n`);

  process.stdout.write(
    `deliverables/${filename}\n` +
      `  ${files.size} archivos · ${(bytes.length / 1024).toFixed(0)} KB\n` +
      `  sha256 ${digest}\n` +
      '  sin dependencias, cachés, credenciales ni datos de prueba\n',
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 1;
});
