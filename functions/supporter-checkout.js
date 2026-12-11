import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import { defineBoolean, defineSecret } from 'firebase-functions/params';
import { onRequest } from 'firebase-functions/v2/https';
import Stripe from 'stripe';
import { db, HttpError, requireId, stamp, steamKey, throttle, userDoc } from './platform.js';
import { steamIdentity } from './providers.js';

const stripeKey = defineSecret('ARC_CHECKOUT_STRIPE_KEY');
const signingSecret = defineSecret('ARC_CHECKOUT_STRIPE_WEBHOOK');
const liveMode = defineBoolean('ARC_STRIPE_LIVE', { default: false });
const website = 'https://www.arcstatistics.xyz';
const productId = 'arc-supporter-lifetime';
const orderPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const orders = db.collection('supporterCheckoutOrders');
const successEvents = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);
const failedEvents = new Set(['checkout.session.async_payment_failed', 'checkout.session.expired']);

export function contributionCents(value) {
  if (typeof value !== 'string' || !/^\d{1,6}(?:\.\d{1,2})?$/.test(value)) {
    throw new HttpError(400, 'invalid_amount');
  }
  const [whole, fraction = ''] = value.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (cents < 300) throw new HttpError(400, 'invalid_amount');
  return cents;
}

function stripeClient() {
  const key = stripeKey.value();
  const mode = liveMode.value() ? 'live' : 'test';
  if (!new RegExp(`^(?:sk|rk)_${mode}_`).test(key)) throw new HttpError(503, 'checkout_unavailable');
  return new Stripe(key, { timeout: 8000, maxNetworkRetries: 1 });
}

async function startCheckout(req) {
  if (!req.is('application/json') || req.rawBody?.length > 4096) throw new HttpError(400, 'invalid_request');
  const steamId = requireId(req.body?.steamId);
  const amount = contributionCents(req.body?.amount);
  const sandbox = !liveMode.value();
  if (req.body?.sandbox !== sandbox) throw new HttpError(503, 'checkout_unavailable');
  await throttle(req.ip ?? 'unknown', 'supporter-checkout', [[60_000, 6], [3_600_000, 30]]);
  await steamIdentity(steamId);

  const stripe = stripeClient();
  const orderId = randomUUID();
  const order = orders.doc(orderId);
  await order.create({ steamId, amount, sandbox, status: 'pending', createdAt: stamp() });
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [{ price_data: { product: productId, currency: 'usd', unit_amount: amount }, quantity: 1 }],
    managed_payments: { enabled: false },
    adaptive_pricing: { enabled: false },
    integration_identifier: 'arc-supporter-ndvkqjws',
    metadata: { arc_supporter_order: orderId },
    success_url: `${website}/supporter/receipt?order=${orderId}`,
    cancel_url: `${website}/${sandbox ? '?checkout=sandbox' : ''}#pricing`,
  }, { idempotencyKey: orderId });
  if (!session.url || session.livemode === sandbox) throw new HttpError(503, 'checkout_unavailable');
  await order.update({ stripeSessionId: session.id });
  return { url: session.url };
}

async function checkoutStatus(orderId) {
  if (typeof orderId !== 'string' || !orderPattern.test(orderId)) throw new HttpError(404, 'order_not_found');
  const order = (await orders.doc(orderId).get()).data();
  if (!order) throw new HttpError(404, 'order_not_found');
  return { status: order.status, sandbox: order.sandbox };
}

async function receiveWebhook(req) {
  const stripe = stripeClient();
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.rawBody, req.get('stripe-signature') ?? '', signingSecret.value());
  } catch {
    throw new HttpError(400, 'invalid_signature');
  }
  if (event.livemode !== liveMode.value()) throw new HttpError(400, 'invalid_mode');
  if (!successEvents.has(event.type) && !failedEvents.has(event.type)) return;
  const orderId = event.data.object.metadata?.arc_supporter_order;
  if (typeof orderId !== 'string' || !orderPattern.test(orderId)) return;

  const session = await stripe.checkout.sessions.retrieve(event.data.object.id);
  if (session.metadata?.arc_supporter_order !== orderId || session.mode !== 'payment' ||
      session.livemode !== event.livemode || session.currency !== 'usd') {
    throw new HttpError(400, 'invalid_session');
  }
  const paid = session.payment_status === 'paid';
  if (!paid && !failedEvents.has(event.type)) return;

  const ref = orders.doc(orderId);
  await db.runTransaction(async tx => {
    const order = (await tx.get(ref)).data();
    if (!order || order.status === 'fulfilled') return;
    if ((order.stripeSessionId && order.stripeSessionId !== session.id) ||
        order.sandbox === session.livemode || order.amount !== session.amount_total) {
      throw new HttpError(400, 'invalid_session');
    }
    if (!paid) {
      tx.update(ref, { status: 'failed' });
      return;
    }
    const account = order.sandbox ? db.collection('supporterCheckoutSandboxUsers').doc(order.steamId) : userDoc(order.steamId);
    const user = (await tx.get(account)).data();
    if (user?.deleting) throw new HttpError(503, 'account_deleting');
    if (!user?.supporter) {
      tx.set(account, { supporter: true, supporterSince: stamp() }, { merge: true });
    }
    tx.update(ref, { status: 'fulfilled', stripeSessionId: session.id, fulfilledAt: stamp() });
  });
}

export const arcSupporterCheckout = onRequest({
  region: 'europe-west1',
  maxInstances: 4,
  timeoutSeconds: 30,
  cors: [website, 'https://arcstatistics.xyz'],
  secrets: [stripeKey, signingSecret, steamKey],
}, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (req.method === 'POST' && req.path === '/checkout') return res.json(await startCheckout(req));
    if (req.method === 'GET' && req.path === '/status') return res.json(await checkoutStatus(req.query.order));
    if (req.method === 'POST' && req.path === '/webhook') {
      await receiveWebhook(req);
      return res.json({ received: true });
    }
    throw new HttpError(404, 'not_found');
  } catch (error) {
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.code });
    logger.error('ARC Supporter checkout request failed', { code: error.code ?? error.type ?? 'internal' });
    return res.status(503).json({ error: 'checkout_unavailable' });
  }
});
