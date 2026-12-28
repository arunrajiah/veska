import Stripe from 'stripe';

let _stripe: Stripe | null = null;

export function getStripe(): Stripe {
  if (!_stripe) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error('STRIPE_SECRET_KEY is not set');
    _stripe = new Stripe(key, { apiVersion: '2026-04-22.dahlia' as any });
  }
  return _stripe;
}

// Stripe counts these in whole units, not hundredths.
const WHOLE_UNITS = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']);

/** Hundredths of a currency unit to the amount Stripe expects. */
export const toStripeAmount = (hundredths: number, currency: string): number =>
  WHOLE_UNITS.has(currency.toLowerCase()) ? Math.round(hundredths / 100) : hundredths;

/** The other way round. */
export const fromStripeAmount = (amount: number, currency: string): number =>
  WHOLE_UNITS.has(currency.toLowerCase()) ? amount * 100 : amount;
