import 'server-only';

import { notFound } from 'next/navigation';
import { isAppError } from './errors';

/**
 * Turns a query's NOT_FOUND into the not-found page. A wrong id in the URL —
 * a typo, a link to someone else's payment — is "esta página no existe", not
 * "algo ha salido mal" with a support reference. Every other error still
 * reaches the error boundary.
 */
export async function orNotFound<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    if (isAppError(error) && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
}
