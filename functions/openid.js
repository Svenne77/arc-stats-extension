import { timingSafeEqual } from 'node:crypto';
import {
  auth, authOrigin, db, extensionIds, HttpError, isKey, randomKey, requireId,
  sha, stamp, throttle, until, userDoc,
} from './platform.js';
import { STEAM_ORIGIN } from './shared.js';
import { steamIdentity } from './providers.js';
import { membershipFields } from './membership.js';

export const OPENID = `${STEAM_ORIGIN}/openid/login`;
export const NS = 'http://specs.openid.net/auth/2.0';
const IDENTIFIER = `${NS}/identifier_select`;
const REQUIRED_SIGNATURES = ['op_endpoint', 'claimed_id', 'identity', 'return_to', 'response_nonce', 'assoc_handle'];
const FLOW_LIFETIME = 10 * 60_000;
const flows = db.collection('authFlows');

function config() {
  const origin = authOrigin.value().replace(/\/$/, '');
  if (!/^https:\/\/[a-z\d][a-z\d.-]*$/i.test(origin)) {
    throw new HttpError(503, 'steam_verification_unconfigured');
  }
  return origin;
}

export function assertionFields(query, flow, now = Date.now()) {
  const signed = typeof query['openid.signed'] === 'string' ? query['openid.signed'].split(',') : [];
  const nonce = query['openid.response_nonce'];
  const at = typeof nonce === 'string' && nonce.length <= 255 && nonce.length > 20
    ? Date.parse(nonce.slice(0, 20)) : NaN;
  const claims = ['https', 'http'].map(protocol => `${protocol}://steamcommunity.com/openid/id/${flow.expectedId}`);
  if (query['openid.ns'] !== NS || query['openid.mode'] !== 'id_res' ||
      query['openid.op_endpoint'] !== OPENID || query['openid.return_to'] !== flow.returnTo ||
      !claims.includes(query['openid.claimed_id']) || query['openid.identity'] !== query['openid.claimed_id'] ||
      !Number.isFinite(at) || at < now - FLOW_LIFETIME || at > now + 60_000 ||
      typeof query['openid.sig'] !== 'string' || typeof query['openid.assoc_handle'] !== 'string' ||
      !REQUIRED_SIGNATURES.every(key => signed.includes(key))) {
    throw new HttpError(401, 'steam_verification_mismatch');
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (!key.startsWith('openid.')) continue;
    if (typeof value !== 'string' || value.length > 2000) throw new HttpError(400, 'invalid_assertion');
    params.set(key, value);
  }
  params.set('openid.mode', 'check_authentication');
  return { params, nonce };
}

export async function beginOpenId({ expectedId, challenge, extensionId }, ip) {
  requireId(expectedId);
  const origin = config();
  if (!isKey(challenge) || typeof extensionId !== 'string' || !/^[a-p]{32}$/.test(extensionId) ||
      !extensionIds.value().split(',').map(id => id.trim()).includes(extensionId)) {
    throw new HttpError(400, 'invalid_extension');
  }
  await Promise.all([
    throttle(`openid:${sha(ip ?? 'unknown')}`, 'start', [[60_000, 10], [3_600_000, 40]]),
    throttle('openid', 'start', [[60_000, 120]]),
  ]);
  const state = randomKey();
  const returnTo = `${origin}/api/steam/callback?state=${state}`;
  await flows.doc(state).create({
    expectedId, challenge, extensionId, returnTo, status: 'started', expiresAt: until(FLOW_LIFETIME),
  });
  const provider = new URL(OPENID);
  provider.search = new URLSearchParams({
    'openid.ns': NS,
    'openid.mode': 'checkid_setup',
    'openid.return_to': returnTo,
    'openid.realm': `${origin}/`,
    'openid.identity': IDENTIFIER,
    'openid.claimed_id': IDENTIFIER,
  });
  return { authorizationUrl: provider.href, state };
}

function requireFlow(flow, status) {
  if (flow?.status !== status || flow.expiresAt.toMillis() <= Date.now()) {
    throw new HttpError(401, 'steam_verification_expired');
  }
  return flow;
}

export async function finishOpenId(query) {
  if (!isKey(query.state)) throw new HttpError(400, 'invalid_state');
  const ref = flows.doc(query.state);
  const flow = requireFlow((await ref.get()).data(), 'started');
  const { params, nonce } = assertionFields(query, flow);
  const response = await fetch(OPENID, {
    method: 'POST', body: params, redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok || !(await response.text()).split(/\r?\n/).includes('is_valid:true')) {
    throw new HttpError(401, 'steam_verification_failed');
  }
  const nonceDoc = db.collection('openidNonces').doc(sha(nonce));
  await db.runTransaction(async tx => {
    const [current, seen] = await tx.getAll(ref, nonceDoc);
    requireFlow(current.data(), 'started');
    if (seen.exists) throw new HttpError(401, 'steam_verification_expired');
    tx.create(nonceDoc, { expiresAt: until(FLOW_LIFETIME * 2) });
    tx.update(ref, { status: 'verified', expiresAt: until(120_000) });
  });
  const redirect = new URL(`https://${flow.extensionId}.chromiumapp.org/steam`);
  redirect.hash = new URLSearchParams({ state: query.state });
  return redirect.href;
}

export async function exchangeOpenId({ state, verifier }) {
  if (!isKey(state) || !isKey(verifier)) throw new HttpError(400, 'invalid_state');
  const ref = flows.doc(state);
  const flow = requireFlow((await ref.get()).data(), 'verified');
  if (!timingSafeEqual(Buffer.from(sha(verifier)), Buffer.from(flow.challenge))) {
    throw new HttpError(401, 'steam_verification_failed');
  }
  const user = userDoc(flow.expectedId);
  const previous = (await user.get()).data();
  if (previous?.deleting) throw new HttpError(409, 'account_deleting');
  const profile = await steamIdentity(flow.expectedId);
  const generation = await db.runTransaction(async tx => {
    const [challenge, account] = await tx.getAll(ref, user);
    requireFlow(challenge.data(), 'verified');
    if (account.get('deleting')) throw new HttpError(409, 'account_deleting');
    const currentGeneration = account.get('generation') ?? randomKey();
    const now = stamp();
    const joined = await membershipFields(tx, account.data());
    tx.delete(ref);
    tx.set(user, {
      ...profile, ...joined, generation: currentGeneration, createdAt: joined.createdAt ?? account.get('createdAt') ?? now, lastLoginAt: now,
    }, { merge: true });
    return currentGeneration;
  });
  const customToken = await auth.createCustomToken(flow.expectedId, {
    steamVerified: true, arcGeneration: generation,
  });
  return { customToken };
}
