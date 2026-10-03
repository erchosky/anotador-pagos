-- 01_extensions_and_types
-- Extensions, enums and domains. Everything else is built on these.
--
-- `money_minor` is the only money type: integer minor units (7500 = 75,00 €).
-- `currency_code` admits EUR only in V1.

set check_function_bodies = off;

create extension if not exists pgcrypto;
create extension if not exists citext;
create extension if not exists btree_gist;
create extension if not exists unaccent;

create schema if not exists app;

create type public.account_type as enum (
    'PAYPAL',
    'CASH',
    'BANK',
    'OTHER'
);

create type public.actor_type as enum (
    'USER',
    'SYSTEM'
);

create type public.agreement_status as enum (
    'DRAFT',
    'ACTIVE',
    'PAUSED',
    'ENDED'
);

create type public.allocation_kind as enum (
    'ALLOCATION',
    'REVERSAL'
);

create type public.attachment_entity as enum (
    'WEEKLY_REPORT',
    'PAYMENT',
    'FINANCE_TRANSACTION'
);

create type public.attachment_kind as enum (
    'IMAGE',
    'DOCUMENT'
);

create type public.attachment_visibility as enum (
    'PRIVATE',
    'SHARED'
);

create type public.billing_period_status as enum (
    'PENDING',
    'PARTIAL',
    'PAID',
    'OVERPAID',
    'VOID',
    'CANCELLED'
);

create type public.closure_event as enum (
    'CLOSED',
    'REOPENED'
);

create type public.closure_status as enum (
    'CLOSED',
    'REOPENED'
);

create type public.comment_subject as enum (
    'WEEKLY_REPORT_VERSION'
);

create type public.confirmation_status as enum (
    'PENDING',
    'CONFIRMED',
    'EXPIRED',
    'REVOKED'
);

create domain public.currency_code as character(3) not null default 'EUR'::bpchar
	constraint currency_code_check check ((value = 'EUR'::bpchar));

create type public.expectation_status as enum (
    'PENDING',
    'CONFIRMED',
    'SKIPPED'
);

create type public.export_kind as enum (
    'PDF',
    'XLSX',
    'CSV',
    'ICS',
    'BACKUP'
);

create type public.export_status as enum (
    'PENDING',
    'READY',
    'FAILED'
);

create type public.funding_allocation_kind as enum (
    'CONSUMPTION',
    'REVERSAL'
);

create type public.funding_lot_status as enum (
    'ACTIVE',
    'REVERSED'
);

create type public.idempotency_status as enum (
    'IN_PROGRESS',
    'SUCCEEDED',
    'FAILED'
);

create type public.member_role as enum (
    'OWNER',
    'CLIENT'
);

create type public.member_status as enum (
    'ACTIVE',
    'REVOKED'
);

create domain public.money_minor as bigint
	constraint money_minor_int4_range check (((value >= '-2147483647'::integer) and (value <= 2147483647)));

create type public.notification_channel as enum (
    'IN_APP',
    'WEB_PUSH'
);

create type public.notification_type as enum (
    'WEEK_PUBLISHED',
    'WEEK_UPDATED',
    'WEEK_UNPUBLISHED',
    'PAYMENT_RECORDED',
    'PAYMENT_OVERDUE',
    'COMMENT_CREATED',
    'REACTION_CREATED',
    'TWITCH_EXPECTED',
    'MONTH_CLOSE_READY',
    'WEEK_UNPUBLISHED_REMINDER',
    'PAYMENT_CONFIRMATION_REQUESTED',
    'PAYMENT_CONFIRMED',
    'PAYMENT_CONFIRMATION_REVOKED',
    'PAYMENT_PROPOSED',
    'PAYMENT_PROPOSAL_REJECTED',
    'PAYMENT_PROPOSAL_CANCELLED',
    'CONFIRMATION_LINK_REQUESTED',
    'INSTALLMENT_OVERDUE',
    'DAY_CANCELLATION_REQUESTED',
    'DAY_CANCELLATION_CONFIRMED',
    'DAY_CANCELLATION_ANNULLED',
    'INSTALLMENT_DUE_SOON',
    'PAYMENT_NOTICE_SUBMITTED',
    'PAYMENT_NOTICE_DISMISSED',
    'AGREEMENT_ENDED',
    'AGREEMENT_REOPENED',
    'PAYMENT_DAY'
);

create type public.payment_kind as enum (
    'PAYMENT',
    'REFUND'
);

create type public.payment_status as enum (
    'RECORDED',
    'VOIDED'
);

create type public.publication_status as enum (
    'PUBLISHED',
    'SUPERSEDED',
    'WITHDRAWN'
);

create type public.recurrence_frequency as enum (
    'MONTHLY'
);

create type public.report_block_type as enum (
    'PARAGRAPH',
    'HEADING',
    'BULLET_LIST',
    'NUMBERED_LIST',
    'IMAGE',
    'GALLERY',
    'ATTACHMENT',
    'LINK',
    'SEPARATOR',
    'CALLOUT',
    'QUOTE'
);

create type public.transaction_status as enum (
    'ACTIVE',
    'VOIDED'
);

create type public.transaction_type as enum (
    'INCOME',
    'EXPENSE',
    'TRANSFER',
    'ADJUSTMENT',
    'OPENING',
    'REFUND',
    'REVERSAL'
);

create type public.upload_purpose as enum (
    'ATTACHMENT',
    'THUMBNAIL',
    'SIGNATURE',
    'PAYMENT_PROOF'
);
