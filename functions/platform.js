import { createHash, randomBytes } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { defineSecret, defineString } from 'firebase-functions/params';
import { isSteamId } from './shared.js';

initializeApp();
export const db = getFirestore();
export const auth = getAuth();
export const userDoc = id => db.collection('users').doc(id);
export const summaryDoc = id => db.collection('reputations').doc(id);
export const stamp = () => Timestamp.now();
export const until = ms => Timestamp.fromMillis(Date.now() + ms);
export const sha = value => createHash('sha256').update(value).digest('base64url');
export const randomKey = () => randomBytes(32).toString('base64url');
export const isKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export const authOrigin = defineString('ARC_AUTH_ORIGIN', { default: 'unconfigured' });
export const extensionIds = defineString('ARC_EXTENSION_IDS', { default: 'unconfigured' });
export const steamKey = defineSecret('STEAM_API_KEY');
export const leetifyKey = defineSecret('LEETIFY_API_KEY');
export const faceitKey = defineSecret('FACEIT_API_KEY');
export const eloHistoryKey = defineSecret('FACEIT_ANALYSER_API_KEY');
export const extensionProxyKey = defineSecret('ARC_EXTENSION_PROXY_SECRET');

export class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function requireId(id) {
  if (!isSteamId(id)) throw new HttpError(400, 'invalid_steam_id');
  return id;
}

export async function identity(req) {
  const match = req.get('authorization')?.match(/^Bearer ([A-Za-z0-9._-]+)$/);
  if (!match) throw new HttpError(401, 'verification_required');
  let token;
  try {
    token = await auth.verifyIdToken(match[1], true);
  } catch {
    throw new HttpError(401, 'verification_required');
  }
  if (!isSteamId(token.uid) || token.firebase.sign_in_provider !== 'custom' ||
      token.steamVerified !== true || !isKey(token.arcGeneration)) {
    throw new HttpError(401, 'verification_required');
  }
  return { id: token.uid, generation: token.arcGeneration, moderator: token.arcModerator === true };
}

export function validateAccount(profile, viewer) {
  if (profile?.generation !== viewer.generation) throw new HttpError(401, 'verification_required');
  if (profile.deleting) throw new HttpError(409, 'account_deleting');
  return profile;
}

export async function getAccount(viewer, tx) {
  const ref = userDoc(viewer.id);
  return validateAccount((await (tx ? tx.get(ref) : ref.get())).data(), viewer);
}

export const readLimit = async (tx, subject, action, period, max) => {
  const window = Math.floor(Date.now() / period);
  const ref = db.collection('rateLimits').doc(sha(`${subject}:${action}:${period}:${window}`));
  const count = (await tx.get(ref)).data()?.count ?? 0;
  if (count >= max) throw new HttpError(429, 'rate_limited');
  return {
    ref,
    data: { count: count + 1, subject, expiresAt: Timestamp.fromMillis((window + 2) * period) },
  };
};

export async function throttle(subject, action, windows) {
  await db.runTransaction(async tx => {
    const limits = await Promise.all(windows.map(([period, max]) =>
      readLimit(tx, subject, action, period, max)));
    for (const { ref, data } of limits) tx.set(ref, data);
  });
}
