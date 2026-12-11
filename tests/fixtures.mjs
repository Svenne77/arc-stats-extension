import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { cert, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');

export const projectId = 'demo-arc-stats';
const authHost = '127.0.0.1:9099';
const firestoreHost = '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST = authHost;
process.env.FIRESTORE_EMULATOR_HOST = firestoreHost;

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const app = initializeApp({
  projectId, credential: cert({ projectId, privateKey, clientEmail: 'fixture@demo-arc-stats.iam.gserviceaccount.com' }),
}, 'arc-fixtures');
export const adminDb = getFirestore(app);
export const adminAuth = getAuth(app);
export const emulatorApi = 'http://127.0.0.1:5000/api';
const authApi = `http://${authHost}/identitytoolkit.googleapis.com/v1`;
const initialAccount = 76561197960265728n + 0xff000000n + BigInt(randomBytes(2).readUInt16BE() * 100);
let sequence = 0n;

export const fixtureId = () => String(initialAccount + ++sequence);
export const makeGeneration = () => randomBytes(32).toString('base64url');

async function tokenRequest(url, body, type = 'application/json') {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': type }, body });
  if (!response.ok) throw new Error(`Fixture sign-in failed: ${response.status} ${await response.text()}`);
  return response.json();
}

export async function makeUser(name, { moderator = false, verified = true, id = fixtureId(), account = true } = {}) {
  const generation = makeGeneration();
  await adminAuth.createUser({ uid: id });
  if (moderator) await adminAuth.setCustomUserClaims(id, { arcModerator: true });
  if (account) {
    await adminDb.collection('users').doc(id).set({
      steamId: id, name, generation, avatar: null, profileRefreshedAt: Timestamp.now(),
    });
  }
  const token = await adminAuth.createCustomToken(id, { steamVerified: verified, arcGeneration: generation });
  const credentials = await tokenRequest(`${authApi}/accounts:signInWithCustomToken?key=demo-arc-stats`,
    JSON.stringify({ token, returnSecureToken: true }));
  return { id, name, ...credentials };
}

export async function refreshUser(user) {
  return tokenRequest(`http://${authHost}/securetoken.googleapis.com/v1/token?key=demo-arc-stats`, new URLSearchParams({
    grant_type: 'refresh_token', refresh_token: user.refreshToken,
  }), 'application/x-www-form-urlencoded');
}

export async function request(path, body = {}, user) {
  const headers = { 'Content-Type': 'application/json' };
  if (user) headers.Authorization = `Bearer ${user.idToken}`;
  const response = await fetch(`${emulatorApi}/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
