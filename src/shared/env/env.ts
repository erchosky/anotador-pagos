/**
 * Environment validation (spec §289).
 *
 * Server variables are only read from server modules; a client bundle that
 * imports `serverEnv` fails the build, which is intentional.
 */

import { z } from 'zod';

const publicSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url('NEXT_PUBLIC_SUPABASE_URL must be a URL'),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20, 'NEXT_PUBLIC_SUPABASE_ANON_KEY is missing'),
  NEXT_PUBLIC_APP_NAME: z.string().default('Anotador Pagos'),
});

/**
 * An empty string is not a value.
 *
 * `.env.example` ships `AUTH_PROVIDER=""` for the reader to fill in, and dotenv
 * hands that through as `''`, which an enum rejects. The failure surfaced as
 * "Usuario o contraseña incorrectos" on every login — the generic message that
 * exists so the form cannot be used to discover accounts — so nobody copying
 * the example file could have told what was wrong. Blank now means absent.
 */
function optionalEnum<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess((value) => (value === '' ? undefined : value), schema.optional());
}

const serverSchema = z
  .object({
    SUPABASE_SERVICE_ROLE_KEY: optionalEnum(z.string().min(20)),
    DATABASE_URL: optionalEnum(z.string()),
    // PEM of the CA that signed the database certificate; required whenever
    // the database is remote in production (src/shared/database/ssl.ts).
    DATABASE_SSL_CA: optionalEnum(z.string().min(64)),
    DATABASE_SSL_INSECURE: optionalEnum(z.enum(['true', 'false'])),
    CRON_SECRET: optionalEnum(z.string().min(16)),
    // Vercel Blob, for the weekly backup kept outside Supabase. Optional:
    // without it the scheduled backup reports that it has nowhere to go.
    BLOB_READ_WRITE_TOKEN: optionalEnum(z.string().min(16)),
    // Web Push (Feature B). Optional: without the keys, no push is sent and
    // the opt-in control is not shown.
    VAPID_PUBLIC_KEY: optionalEnum(z.string().min(32)),
    VAPID_PRIVATE_KEY: optionalEnum(z.string().min(32)),
    VAPID_SUBJECT: optionalEnum(z.string().regex(/^(mailto:|https:)/)),
    LOG_LEVEL: z.preprocess(
      (value) => (value === '' || value === undefined ? 'info' : value),
      z.enum(['debug', 'info', 'warn', 'error']),
    ),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_POOL_MAX: z.preprocess(
      (value) => (value === '' || value === undefined ? 4 : value),
      z.coerce.number().int().min(1).max(20),
    ),
    // Development substitutes for the Supabase services (ADR-014).
    AUTH_PROVIDER: optionalEnum(z.enum(['supabase', 'local'])),
    LOCAL_AUTH_SECRET: optionalEnum(z.string().min(16)),
    STORAGE_PROVIDER: optionalEnum(z.enum(['supabase', 'filesystem'])),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;

    // Belt and braces: the local providers already refuse to load in
    // production, and the environment refuses to describe them.
    if (env.AUTH_PROVIDER === 'local') {
      ctx.addIssue({ code: 'custom', message: 'AUTH_PROVIDER=local is not allowed in production' });
    }
    if (env.STORAGE_PROVIDER === 'filesystem') {
      ctx.addIssue({ code: 'custom', message: 'STORAGE_PROVIDER=filesystem is not allowed in production' });
    }
    if (!env.DATABASE_URL) {
      ctx.addIssue({ code: 'custom', message: 'DATABASE_URL is required in production' });
    } else if (!/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(env.DATABASE_URL) && !env.DATABASE_SSL_CA) {
      ctx.addIssue({ code: 'custom', message: 'DATABASE_SSL_CA is required in production: the database certificate must be verified' });
    }
    if (env.DATABASE_SSL_INSECURE === 'true') {
      ctx.addIssue({ code: 'custom', message: 'DATABASE_SSL_INSECURE is not allowed in production' });
    }
    if (!env.SUPABASE_SERVICE_ROLE_KEY) {
      ctx.addIssue({ code: 'custom', message: 'SUPABASE_SERVICE_ROLE_KEY is required in production' });
    }
  });

export type PublicEnv = z.infer<typeof publicSchema>;
export type ServerEnv = z.infer<typeof serverSchema>;

function format(error: z.ZodError): string {
  return error.issues.map((issue) => `  • ${issue.path.join('.')}: ${issue.message}`).join('\n');
}

/**
 * Next.js inlines `process.env.NEXT_PUBLIC_*` at build time only when accessed
 * as a static property, so they are listed literally here.
 */
function readPublicEnv() {
  return {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_APP_NAME: process.env.NEXT_PUBLIC_APP_NAME,
  };
}

let cachedPublicEnv: PublicEnv | undefined;

function parsedPublicEnv(): PublicEnv {
  if (!cachedPublicEnv) {
    const parsed = publicSchema.safeParse(readPublicEnv());
    if (!parsed.success) {
      throw new Error(`Invalid public environment:\n${format(parsed.error)}`);
    }
    cachedPublicEnv = parsed.data;
  }
  return cachedPublicEnv;
}

/**
 * Validated on first access rather than on import, so a machine with no
 * `.env.local` reaches `/configuracion` and is told what is missing instead of
 * crashing every route that happens to sit downstream of this module.
 */
export const publicEnv: PublicEnv = {
  get NEXT_PUBLIC_SUPABASE_URL() {
    return parsedPublicEnv().NEXT_PUBLIC_SUPABASE_URL;
  },
  get NEXT_PUBLIC_SUPABASE_ANON_KEY() {
    return parsedPublicEnv().NEXT_PUBLIC_SUPABASE_ANON_KEY;
  },
  // Read straight from the environment: the name is cosmetic and must not be
  // the reason `/configuracion` cannot render.
  get NEXT_PUBLIC_APP_NAME() {
    return process.env.NEXT_PUBLIC_APP_NAME || 'Anotador Pagos';
  },
};

/** A variable the app needs, and whether this machine has it. */
export interface ConfigurationRequirement {
  name: string;
  present: boolean;
  description: string;
}

export interface ConfigurationStatus {
  configured: boolean;
  mode: 'supabase' | 'local';
  requirements: ConfigurationRequirement[];
}

/**
 * What is missing before the app can serve a single page, without throwing.
 *
 * Two shapes are legitimate: a Supabase project, or the development providers
 * of ADR-014 against a plain PostgreSQL. Which one is being attempted is read
 * from `AUTH_PROVIDER`, so a half-configured machine is told about the setup it
 * chose rather than about the other one.
 */
export function configurationStatus(): ConfigurationStatus {
  const local = process.env.NODE_ENV !== 'production' && process.env.AUTH_PROVIDER === 'local';

  const requirements: ConfigurationRequirement[] = local
    ? [
        {
          name: 'DATABASE_URL',
          present: Boolean(process.env.DATABASE_URL),
          description: 'Cadena de conexión a tu PostgreSQL local.',
        },
        {
          name: 'LOCAL_AUTH_SECRET',
          present: (process.env.LOCAL_AUTH_SECRET ?? '').length >= 16,
          description: 'Secreto para firmar la sesión de desarrollo (16 caracteres o más).',
        },
      ]
    : [
        {
          name: 'NEXT_PUBLIC_SUPABASE_URL',
          present: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL),
          description: 'URL del proyecto de Supabase.',
        },
        {
          name: 'NEXT_PUBLIC_SUPABASE_ANON_KEY',
          present: (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '').length >= 20,
          description: 'Clave publicable; viaja al navegador.',
        },
        {
          name: 'SUPABASE_SERVICE_ROLE_KEY',
          present: (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').length >= 20,
          description: 'Clave privada; solo se usa en el servidor.',
        },
        {
          name: 'DATABASE_URL',
          present: Boolean(process.env.DATABASE_URL),
          description: 'Conexión directa a la base de datos del proyecto (ADR-014).',
        },
        ...(process.env.NODE_ENV === 'production'
          ? [
              {
                name: 'DATABASE_SSL_CA',
                present: (process.env.DATABASE_SSL_CA ?? '').includes('-----BEGIN CERTIFICATE-----'),
                description: 'Certificado (PEM) de la CA de Supabase con el que se verifica la base de datos.',
              },
            ]
          : []),
      ];

  return {
    configured: requirements.every((requirement) => requirement.present),
    mode: local ? 'local' : 'supabase',
    requirements,
  };
}

let cachedServerEnv: ServerEnv | undefined;

export function serverEnv(): ServerEnv {
  if (typeof window !== 'undefined') {
    throw new Error('serverEnv() must never be called from client code');
  }
  if (!cachedServerEnv) {
    const parsed = serverSchema.safeParse(process.env);
    if (!parsed.success) {
      throw new Error(`Invalid server environment:\n${format(parsed.error)}`);
    }
    cachedServerEnv = parsed.data;
  }
  return cachedServerEnv;
}

/** Throws unless the service role key is configured (admin-only scripts). */
export function requireServiceRoleKey(): string {
  const key = serverEnv().SUPABASE_SERVICE_ROLE_KEY;
  if (!key) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is required for this operation but is not configured');
  }
  return key;
}

