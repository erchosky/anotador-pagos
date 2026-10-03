-- 2026-09-24 · Marks read the «semana sin publicar» reminders of installments
-- settled from the history (July and August, 8 in production).
--
-- Since 0059 run_notification_jobs no longer creates this reminder for an
-- installment a historical payment settled; these were created before that.
-- The ones for weeks that really are unpublished (September) stay unread.
-- Idempotent: a second run touches nothing. Only read_at changes.

begin;

update public.notifications n
   set read_at = now()
 where n.type = 'WEEK_UNPUBLISHED_REMINDER'
   and n.read_at is null
   and n.entity_type = 'billing_period'
   and exists (
     select 1
       from public.payment_allocations pa
       join public.payments p on p.id = pa.payment_id
      where pa.billing_period_id = n.entity_id
        and p.historical
        and p.status = 'RECORDED'
   );

-- Expect 0 afterwards.
select count(*) as history_reminders_unread
  from public.notifications n
 where n.type = 'WEEK_UNPUBLISHED_REMINDER' and n.read_at is null
   and exists (select 1 from public.payment_allocations pa join public.payments p on p.id = pa.payment_id
                where pa.billing_period_id = n.entity_id and p.historical and p.status = 'RECORDED');

commit;
