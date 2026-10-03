/**
 * How long a shared receipt lives, in days.
 *
 * A receipt is shared right after the payment and looked at once or twice, so
 * a public URL that outlives that is a liability with nothing on the other
 * side. Thirty days is generous for the real use and short enough that a link
 * which leaks stops working on its own. Nothing is lost when it lapses: the
 * OWNER regenerates it, which revokes the old one in the same act. The
 * confirmation link lives fourteen days — the same order of magnitude, on
 * purpose, so there is one mental model and not two.
 *
 * It lives here and not in `actions.ts` because a `'use server'` file may
 * export nothing but async functions.
 */
export const RECEIPT_LINK_DAYS = 30;
