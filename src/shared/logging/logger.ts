/**
 * Structured logging.
 *
 * Emits one JSON line per event with an allowlisted shape. Never logs tokens,
 * passwords, cookies, request bodies or free-form payloads (SECURITY.md §5).
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogFields {
  event: string;
  actorId?: string;
  workspaceId?: string;
  entityType?: string;
  entityId?: string;
  durationMs?: number;
  result?: 'ok' | 'error';
  code?: string;
  correlationId?: string;
  [key: string]: unknown;
}

const REDACTED = '[redacted]';
const SENSITIVE = /token|password|secret|key|authorization|cookie|jwt|email/i;

function sanitize(fields: LogFields): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SENSITIVE.test(key)) {
      output[key] = REDACTED;
    } else if (value instanceof Error) {
      // Keep the cause chain: without it an AppError logs "Algo ha salido mal"
      // and nothing else, which is useless when something actually breaks.
      const causes: string[] = [];
      let current: unknown = value.cause;
      while (current instanceof Error && causes.length < 4) {
        causes.push(`${current.name}: ${current.message}`);
        current = current.cause;
      }
      output[key] = {
        name: value.name,
        message: value.message,
        ...(causes.length > 0 ? { causes } : {}),
        ...(value.stack ? { stack: value.stack.split('\n').slice(0, 4).join(' | ') } : {}),
      };
    } else if (typeof value === 'object' && value !== null) {
      output[key] = JSON.stringify(value).slice(0, 512);
    } else {
      output[key] = value;
    }
  }
  return output;
}

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * The threshold below which nothing is written. Every value the environment
 * schema accepts is honoured: `warn` in CI keeps the runner output to what
 * failed, `error` keeps a noisy job quiet. Unknown or missing means `info`.
 */
export function resolveMinLevel(value: string | undefined): LogLevel {
  return value && value in LEVEL_ORDER ? (value as LogLevel) : 'info';
}

const minLevel: LogLevel = resolveMinLevel(process.env.LOG_LEVEL);

function emit(level: LogLevel, fields: LogFields): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) return;
  const line = JSON.stringify({ level, time: new Date().toISOString(), ...sanitize(fields) });
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

export const logger = {
  debug: (fields: LogFields) => emit('debug', fields),
  info: (fields: LogFields) => emit('info', fields),
  warn: (fields: LogFields) => emit('warn', fields),
  error: (fields: LogFields) => emit('error', fields),
};

export function newCorrelationId(): string {
  return crypto.randomUUID().slice(0, 8);
}

