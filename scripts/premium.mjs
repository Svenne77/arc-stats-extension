import { createRequire } from 'node:module';
import { isSteamId } from '../functions/shared.js';

const [projectId, id, action] = process.argv.slice(2);
if (!/^[a-z][a-z0-9-]{4,29}$/.test(projectId ?? '') || !isSteamId(id) || !['grant', 'revoke'].includes(action)) {
  throw new Error('Usage: node scripts/premium.mjs FIREBASE_PROJECT_ID STEAM_ID64 grant|revoke');
}
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { applicationDefault, initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const db = getFirestore(initializeApp({ credential: applicationDefault(), projectId }));
const account = db.collection('users').doc(id);
await db.runTransaction(async tx => {
  const user = (await tx.get(account)).data();
  if (!user?.generation || user.deleting) throw new Error('An active Steam-verified Arc Stats account is required.');
  tx.update(account, { arcPremium: action === 'grant' });
});
console.log(`Premium status ${action === 'grant' ? 'granted' : 'revoked'} for ${id} in ${projectId}.`);
