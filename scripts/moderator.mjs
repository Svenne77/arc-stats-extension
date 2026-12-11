import { createRequire } from 'node:module';
import { isSteamId } from '../functions/shared.js';

const [projectId, id, action] = process.argv.slice(2);
if (!/^[a-z][a-z0-9-]{4,29}$/.test(projectId ?? '') || !isSteamId(id) || !['grant', 'revoke'].includes(action)) {
  throw new Error('Usage: node scripts/moderator.mjs FIREBASE_PROJECT_ID STEAM_ID64 grant|revoke');
}
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { applicationDefault, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const auth = getAuth(initializeApp({ credential: applicationDefault(), projectId }));
const user = await auth.getUser(id);
const claims = { ...user.customClaims };
if (action === 'grant') claims.arcModerator = true;
else delete claims.arcModerator;
await auth.setCustomUserClaims(id, claims);
await auth.revokeRefreshTokens(id);
console.log(`Moderator access ${action === 'grant' ? 'granted' : 'revoked'} for ${id} in ${projectId}.`);
