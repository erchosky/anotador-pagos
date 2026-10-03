/**
 * The ceiling for a voluntary extra when the request does not carry one.
 * Mirrors the default of `app_settings.max_extra_minor` (0054); the database
 * is the authority, this is only what the form shows before it answers.
 */
export const DEFAULT_MAX_EXTRA_MINOR = 50_000;
