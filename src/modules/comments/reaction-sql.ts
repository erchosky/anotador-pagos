/**
 * Toggle a reaction in one statement.
 *
 * Read-then-write (select, then delete or insert) let two taps in flight at
 * once end in `23505` — a 500 for a thumbs-up. The delete and the insert are
 * now one statement: the delete runs first; the insert only happens when
 * nothing was deleted; and a concurrent insert that wins the race is
 * absorbed by `on conflict do nothing`. Two taps at once leave the reaction
 * either on or off, never duplicated and never an error.
 *
 * Parameters: $1 version, $2 user, $3 emoji, $4 workspace.
 */
export const TOGGLE_REACTION_SQL = `
  with removed as (
    delete from public.reactions
     where subject_id = $1 and user_id = $2 and emoji = $3
     returning id
  ),
  added as (
    insert into public.reactions (workspace_id, subject_id, user_id, emoji)
    select $4, $1, $2, $3
     where not exists (select 1 from removed)
    on conflict (subject_type, subject_id, user_id, emoji) do nothing
    returning id
  )
  select (select count(*) from removed)::int as removed, (select count(*) from added)::int as added
`;
