/**
 * The run as a whole failed when it could not finish, or when it had work and
 * none of it succeeded. Partial failures are reported and retried next night;
 * a night where every deletion failed must not answer 200. Pure, so the cron
 * route's verdict has a unit test.
 */
export function runFailed(outcome: {
  fatal: boolean;
  cleanup: { due: number; removed: number };
  uploads: { expired: number; removed: number };
}): boolean {
  return (
    outcome.fatal ||
    (outcome.cleanup.due > 0 && outcome.cleanup.removed === 0) ||
    (outcome.uploads.expired > 0 && outcome.uploads.removed === 0)
  );
}
