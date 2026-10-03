import { describe, expect, it } from 'vitest';
import { buildPushPayload, isPushable, shouldPush, type PushContext } from './payload';

function context(type: string, overrides: Partial<PushContext> = {}): PushContext {
  return {
    id: 'n1',
    type,
    deepLink: '/cliente/semanas/abc',
    payload: {},
    role: 'CLIENT',
    clientName: 'Ana',
    periodAmountMinor: null,
    ...overrides,
  };
}

const installment = { outstanding_minor: 7500, starts_on: '2026-10-01', ends_on: '2026-10-07' };

function text(ctx: PushContext): string {
  const payload = buildPushPayload(ctx);
  // Intl puts a no-break space before «€», which is right on a phone and noise in an assertion.
  return `${payload.title} · ${payload.body}`.replace(/\u00a0/g, ' ');
}

describe('push payload (0064)', () => {
  it('says «¡Hoy es día de pago!» to both sides, each with their own line', () => {
    expect(text(context('PAYMENT_DAY', { payload: installment }))).toBe(
      '¡Hoy es día de pago! 😃 · Te tocan 75 €. Entra para ver la cuota.',
    );
    expect(text(context('PAYMENT_DAY', { role: 'OWNER', payload: installment }))).toBe(
      '¡Hoy es día de pago! 😃 · Ana tiene que pagarte 75 € hoy.',
    );
  });

  it('tells the CLIENT what is left, not the whole installment, around the payment day', () => {
    const partial = { ...installment, outstanding_minor: 2550 };
    expect(text(context('INSTALLMENT_DUE_SOON', { payload: partial }))).toBe('Mañana es día de pago · Recuerda: mañana tocan 25,50 €.');
    expect(text(context('INSTALLMENT_OVERDUE', { payload: partial }))).toBe(
      'Se te ha pasado la cuota · Aún quedan 25,50 € por pagar. Cuando puedas, ponte al día.',
    );
  });

  it('names the CLIENT on the OWNER side, and falls back when there is no name', () => {
    expect(text(context('PAYMENT_OVERDUE', { role: 'OWNER', payload: installment }))).toBe(
      'Cuota sin cobrar · Ana aún te debe 75 € (1 – 7 oct).',
    );
    expect(text(context('PAYMENT_NOTICE_SUBMITTED', { role: 'OWNER', clientName: null, payload: { amount_minor: 7500, paid_on: '2026-10-08' } }))).toBe(
      'Tu cliente dice que te ha pagado · 75 € el 8 oct. Revísalo y apúntalo.',
    );
  });

  it('splits a signed payment into the payment and the extra', () => {
    expect(text(context('PAYMENT_CONFIRMED', { role: 'OWNER', payload: { amount_minor: 7500, extra_minor: 0 } }))).toBe(
      '¡Pago firmado! · Ana ha firmado un pago de 75 €. Ya está apuntado.',
    );
    expect(text(context('PAYMENT_CONFIRMED', { role: 'OWNER', payload: { amount_minor: 8500, extra_minor: 1000 } }))).toBe(
      '¡Pago firmado! · Ana ha firmado 75 € + 10 € extra 🎉',
    );
  });

  it('gives a new installment its dates and amount, and an updated one only its dates', () => {
    expect(text(context('WEEK_PUBLISHED', { payload: { starts_on: '2026-10-01', ends_on: '2026-10-07' }, periodAmountMinor: 7500 }))).toBe(
      'Ya tienes tu cuota nueva · Del 1 al 7 oct: 75 €. Entra para ver el trabajo hecho.',
    );
    expect(text(context('WEEK_UPDATED', { payload: { starts_on: '2026-09-29', ends_on: '2026-10-05' } }))).toBe(
      'Tu cuota se ha actualizado · Cuota del 29 sept al 5 oct. Entra para ver qué ha cambiado.',
    );
  });

  it('reads well without the data it hoped for', () => {
    for (const type of ['PAYMENT_DAY', 'INSTALLMENT_DUE_SOON', 'INSTALLMENT_OVERDUE', 'WEEK_PUBLISHED', 'PAYMENT_CONFIRMATION_REQUESTED', 'DAY_CANCELLATION_REQUESTED']) {
      const { title, body } = buildPushPayload(context(type));
      expect(title.length).toBeGreaterThan(0);
      expect(body).not.toMatch(/undefined|null|NaN/);
    }
  });

  it('keeps emojis to the payment day and the extra', () => {
    const emoji = /\p{Extended_Pictographic}/u;
    const quiet = [
      'INSTALLMENT_DUE_SOON',
      'INSTALLMENT_OVERDUE',
      'WEEK_PUBLISHED',
      'WEEK_UPDATED',
      'PAYMENT_CONFIRMATION_REQUESTED',
      'DAY_CANCELLATION_REQUESTED',
      'DAY_CANCELLATION_CONFIRMED',
      'DAY_CANCELLATION_ANNULLED',
      'PAYMENT_NOTICE_SUBMITTED',
      'PAYMENT_NOTICE_DISMISSED',
      'AGREEMENT_ENDED',
      'AGREEMENT_REOPENED',
      'PAYMENT_OVERDUE',
    ];
    for (const type of quiet) expect(text(context(type, { payload: installment }))).not.toMatch(emoji);
  });

  it('refuses to send a tap anywhere but inside the app', () => {
    for (const link of ['https://evil.example', '//evil.example', null, '/\\evil.example', '/%5Cevil.example']) {
      expect(buildPushPayload(context('WEEK_PUBLISHED', { deepLink: link })).url).toBe('/');
    }
    expect(buildPushPayload(context('WEEK_PUBLISHED')).url).toBe('/cliente/semanas/abc');
  });

  it('carries the unread count for the app icon, and nothing when it is unknown', () => {
    expect(buildPushPayload(context('INSTALLMENT_OVERDUE'), 3).badge).toBe(3);
    expect(buildPushPayload(context('INSTALLMENT_OVERDUE'), 0).badge).toBe(0);
    expect(buildPushPayload(context('INSTALLMENT_OVERDUE'))).not.toHaveProperty('badge');
    expect(buildPushPayload(context('INSTALLMENT_OVERDUE'), -1)).not.toHaveProperty('badge');
  });

  it('knows which notification types are worth a push', () => {
    expect(isPushable('PAYMENT_CONFIRMED')).toBe(true);
    expect(isPushable('PAYMENT_PROPOSED')).toBe(false); // OUT OF V1 / dormant
    expect(isPushable('PAYMENT_DAY')).toBe(true);
    expect(isPushable('INSTALLMENT_OVERDUE')).toBe(true);
    expect(isPushable('MONTH_CLOSE_READY')).toBe(false);
    expect(isPushable('AGREEMENT_REOPENED')).toBe(true);
  });

  it('pushes the OWNER’s overdue reminder once per installment, however many weeks it stays in the inbox', () => {
    expect(shouldPush({ type: 'PAYMENT_OVERDUE', payload: { first: true } })).toBe(true);
    expect(shouldPush({ type: 'PAYMENT_OVERDUE', payload: { first: false } })).toBe(false);
    // Rows written before 0064 have no `first`: they never buzz.
    expect(shouldPush({ type: 'PAYMENT_OVERDUE', payload: {} })).toBe(false);
    expect(shouldPush({ type: 'PAYMENT_DAY', payload: {} })).toBe(true);
    expect(shouldPush({ type: 'MONTH_CLOSE_READY', payload: {} })).toBe(false);
  });
});
