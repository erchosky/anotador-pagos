/**
 * Application errors.
 *
 * Users see Spanish, actionable messages. Technical detail never reaches the
 * UI; it goes to the structured log together with a correlation id the user can
 * quote for support (SECURITY.md §7, spec §193).
 */

export type AppErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION'
  | 'CONFLICT'
  | 'VERSION_CONFLICT'
  | 'RATE_LIMITED'
  | 'INSUFFICIENT_FUNDS'
  | 'INVARIANT'
  | 'STORAGE'
  | 'UNAVAILABLE'
  | 'UNEXPECTED';

const DEFAULT_MESSAGES: Record<AppErrorCode, string> = {
  UNAUTHENTICATED: 'Tu sesión ha caducado. Vuelve a iniciar sesión.',
  FORBIDDEN: 'No tienes permiso para hacer esto.',
  NOT_FOUND: 'No hemos encontrado lo que buscabas.',
  VALIDATION: 'Revisa los datos introducidos.',
  CONFLICT: 'Esta operación entra en conflicto con datos existentes.',
  VERSION_CONFLICT: 'Este contenido se ha modificado desde otro dispositivo.',
  RATE_LIMITED: 'Has hecho demasiadas peticiones. Inténtalo en unos minutos.',
  INSUFFICIENT_FUNDS: 'No hay saldo suficiente en la cuenta seleccionada.',
  INVARIANT: 'La operación dejaría los datos en un estado incoherente.',
  STORAGE: 'No hemos podido guardar el archivo.',
  UNAVAILABLE: 'El servicio no está disponible ahora mismo.',
  UNEXPECTED: 'Algo ha salido mal. Inténtalo de nuevo.',
};

export interface AppErrorOptions {
  /** Spanish message shown to the user. Falls back to the code's default. */
  message?: string;
  /** Field-level messages for forms, keyed by field name. */
  fieldErrors?: Record<string, string>;
  /** Safe structured context for logs. Never include secrets. */
  context?: Record<string, unknown>;
  cause?: unknown;
}

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly fieldErrors?: Record<string, string>;
  readonly context?: Record<string, unknown>;

  constructor(code: AppErrorCode, options: AppErrorOptions = {}) {
    super(options.message ?? DEFAULT_MESSAGES[code], { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    if (options.fieldErrors) this.fieldErrors = options.fieldErrors;
    if (options.context) this.context = options.context;
  }

  static from(error: unknown): AppError {
    if (error instanceof AppError) return error;
    return new AppError('UNEXPECTED', { cause: error });
  }
}

export const unauthenticated = (options?: AppErrorOptions) => new AppError('UNAUTHENTICATED', options);
export const forbidden = (options?: AppErrorOptions) => new AppError('FORBIDDEN', options);
export const notFound = (options?: AppErrorOptions) => new AppError('NOT_FOUND', options);
export const conflict = (options?: AppErrorOptions) => new AppError('CONFLICT', options);
export const rateLimited = (options?: AppErrorOptions) => new AppError('RATE_LIMITED', options);

/**
 * Maps the typed errors raised by our PostgreSQL functions (ADR-011) to
 * application errors. Our functions raise with `ERRCODE` in the `AP###` range
 * and a machine-readable `MESSAGE`.
 */
const PG_ERROR_MAP: Record<string, AppErrorCode> = {
  AP001: 'FORBIDDEN',
  AP002: 'NOT_FOUND',
  AP003: 'VALIDATION',
  AP004: 'CONFLICT',
  AP005: 'VERSION_CONFLICT',
  AP006: 'INSUFFICIENT_FUNDS',
  AP007: 'INVARIANT',
  AP008: 'RATE_LIMITED',
  AP009: 'UNAVAILABLE',
  '23505': 'CONFLICT',
  '23503': 'CONFLICT',
  '23514': 'INVARIANT',
  '23P01': 'CONFLICT',
  '42501': 'FORBIDDEN',
  PGRST301: 'UNAUTHENTICATED',
};

/**
 * The database still calls a billing period a "semana": renaming it would mean
 * rewriting every function body for a word. The interface calls it a cuota, so
 * the one word is translated here, on the only path a SQL message takes to a
 * screen. `errors.test.ts` holds this to every message in `supabase/schema`.
 */
export function inInstallmentWords(message: string): string {
  return message
    .replace(/\bsemanas\b/g, 'cuotas')
    .replace(/\bsemana\b/g, 'cuota')
    .replace(/\bSemanas\b/g, 'Cuotas')
    .replace(/\bSemana\b/g, 'Cuota');
}

export function fromPostgresError(error: { code?: string | null; message?: string; details?: string | null }): AppError {
  const code = error.code ? PG_ERROR_MAP[error.code] : undefined;
  // Our own functions raise `reason|Mensaje para la persona`. The reason is a
  // domain code (PROPOSAL_ALREADY_OPEN, UPLOAD_EXPIRED…) that goes to the log
  // and to the action's context; only the message after the bar reaches the
  // screen. A PostgreSQL error (23505, 23514…) never does: it is mapped to a
  // generic message so a constraint or relation name cannot leak.
  const parts = error.message?.split('|');
  const reason = parts && parts.length > 1 && /^[a-z0-9_]+$/.test(parts[0] ?? '') ? parts[0]!.toUpperCase() : undefined;
  const context: Record<string, unknown> = { pgCode: error.code, pgDetails: error.details, reason };
  if (!code) return new AppError('UNEXPECTED', { context, cause: error });
  const userMessage = reason ? inInstallmentWords(parts?.[1]?.trim() ?? '') || undefined : undefined;
  return new AppError(code, userMessage ? { message: userMessage, context } : { context });
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
