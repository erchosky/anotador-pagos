import 'server-only';

import { z } from 'zod';
import { isDateOnly } from '@/shared/dates';
import { isInternalPath } from './internal-path';
import { AppError, isAppError, type AppErrorCode } from '@/shared/errors';
import { logger, newCorrelationId } from '@/shared/logging';
import { requireOwner, requireSession, type Session } from '@/shared/auth';

/**
 * Server action plumbing.
 *
 * Every action: validates its input with Zod, checks permissions server-side
 * (independently of RLS, §143), maps typed database errors to Spanish messages,
 * and never leaks technical detail to the UI (§193).
 */

export type ActionState<T = undefined> =
  | { status: 'idle' }
  | { status: 'success'; data: T; message?: string }
  | { status: 'error'; message: string; code?: AppErrorCode; fieldErrors?: Record<string, string>; correlationId?: string };

export const idle: ActionState<never> = { status: 'idle' };

function formDataToObject(formData: FormData): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of formData.entries()) {
    if (value instanceof File) {
      output[key] = value;
      continue;
    }
    const existing = output[key];
    if (existing === undefined) {
      output[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      output[key] = [existing, value];
    }
  }
  return output;
}

function fieldErrorsOf(error: z.ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || '_form';
    fieldErrors[key] ??= issue.message;
  }
  return fieldErrors;
}

interface ActionOptions {
  /** Used in logs and in the "quote this code" support hint. */
  name: string;
  /** OWNER-only by default; a few actions (comments, reactions) allow members. */
  role?: 'OWNER' | 'MEMBER';
  successMessage?: string;
  /**
   * Whether the action may run while the installation is READ_ONLY or in
   * MAINTENANCE (0048). Off by default: an action writes, and the mode says
   * nothing is written. The database refuses too; this is the friendly layer.
   */
  allowedInReadOnly?: boolean;
}

export const READ_ONLY_MESSAGE =
  'La aplicación está en modo de solo lectura durante unos minutos. No se ha guardado nada.';

type Handler<TInput, TOutput> = (input: TInput, session: Session) => Promise<TOutput>;

/** Builds an action usable with `useActionState`. */
export function formAction<TSchema extends z.ZodType, TOutput>(
  options: ActionOptions,
  schema: TSchema,
  handler: Handler<z.output<TSchema>, TOutput>,
) {
  return async (_previous: ActionState<TOutput>, formData: FormData): Promise<ActionState<TOutput>> => {
    const correlationId = newCorrelationId();
    const startedAt = performance.now();

    try {
      const session = options.role === 'MEMBER' ? await requireSession() : await requireOwner();
      if (session.mode !== 'NORMAL' && !options.allowedInReadOnly) {
        throw new AppError('UNAVAILABLE', { message: READ_ONLY_MESSAGE, context: { mode: session.mode } });
      }
      const parsed = schema.safeParse(formDataToObject(formData));

      if (!parsed.success) {
        return {
          status: 'error',
          message: 'Revisa los datos introducidos.',
          fieldErrors: fieldErrorsOf(parsed.error),
        };
      }

      const data = await handler(parsed.data, session);

      logger.info({
        event: `action.${options.name}`,
        result: 'ok',
        actorId: session.userId,
        workspaceId: session.workspaceId,
        durationMs: Math.round(performance.now() - startedAt),
        correlationId,
      });

      return options.successMessage
        ? { status: 'success', data, message: options.successMessage }
        : { status: 'success', data };
    } catch (error) {
      const appError = AppError.from(error);
      logger.error({
        event: `action.${options.name}`,
        result: 'error',
        code: appError.code,
        correlationId,
        durationMs: Math.round(performance.now() - startedAt),
        error: appError,
        context: appError.context,
      });

      return {
        status: 'error',
        message: appError.message,
        code: appError.code,
        ...(appError.fieldErrors ? { fieldErrors: appError.fieldErrors } : {}),
        ...(appError.code === 'UNEXPECTED' ? { correlationId } : {}),
      };
    }
  };
}

export { isAppError };

export { zMoneyMinor, zOptionalMoneyMinor } from './money-schema';

/**
 * One definition of "a date", shared by every form, action and export.
 *
 * It used to be a regex, which accepted the 31st of February. `isDateOnly` is
 * the same check the domain uses, so a date cannot be valid in one layer and
 * invalid in the next.
 */
export const zDateOnly = z.string().refine(isDateOnly, 'Fecha no válida.');

/**
 * A path inside this app to revalidate or return to after an action. Never a
 * host (`isInternalPath`), and `revalidatePath` is not the place to find out.
 */
export const zReturnPath = z
  .string()
  .max(200)
  .refine((value) => isInternalPath(value, 200), 'Ruta no válida.');

