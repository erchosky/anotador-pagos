-- 0055 · Views are read-only for sessions
--
-- On Supabase, every relation the `postgres` role creates receives ALL
-- privileges for anon, authenticated and service_role through the project's
-- default ACLs. 0054 dropped and recreated seven views and re-granted SELECT
-- to authenticated, which added nothing to the ALL those defaults had already
-- given; `client_payment_refunds` and `payment_balances` are auto-updatable,
-- so a signed-in CLIENT could have written refund rows through the first one
-- as the view's owner. Sessions read views; they never write them.
revoke insert, update, delete, truncate, references, trigger
  on public.client_payment_confirmations, public.client_payment_history, public.client_payment_refunds,
     public.client_payments, public.payment_balances, public.monthly_obligations, public.payment_extras
  from public, anon, authenticated;
revoke all on public.client_payment_confirmations, public.client_payment_history, public.client_payment_refunds,
     public.client_payments, public.payment_balances, public.monthly_obligations, public.payment_extras
  from public, anon;
grant select on public.client_payment_confirmations, public.client_payment_history, public.client_payment_refunds,
     public.client_payments, public.payment_balances, public.monthly_obligations, public.payment_extras
  to authenticated;
