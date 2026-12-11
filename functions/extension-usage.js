import { FieldValue } from 'firebase-admin/firestore';
import { db, sha, stamp, throttle, userDoc } from './platform.js';
import { steamIdentity } from './providers.js';

const usageStats = db.doc('publicStats/usage');
const extensionUser = id => db.collection('extensionUsers').doc(sha('arc-extension-user:' + id));

export async function publicUsage() {
  const stats = await usageStats.get();
  return { profilesAnalyzed: stats.get('profilesAnalyzed') ?? 0, uniqueUsers: stats.get('uniqueUsers') ?? 0 };
}

export async function recordExtensionUse(id, ip) {
  const seen = extensionUser(id);
  if ((await seen.get()).exists) return { recorded: true };
  await throttle('extension-use:' + sha(ip ?? 'unknown'), 'new-viewer', [[60_000, 10], [86_400_000, 60]]);
  const account = userDoc(id);
  if (!(await account.get()).get('generation')) {
    await throttle('extension-use', 'steam-lookup', [[60_000, 120], [86_400_000, 5_000]]);
    await steamIdentity(id);
  }
  await db.runTransaction(async tx => {
    const [existing, user] = await tx.getAll(seen, account);
    if (existing.exists || user.get('deleting')) return;
    tx.create(seen, { firstSeenAt: stamp() });
    tx.set(usageStats, { uniqueUsers: FieldValue.increment(1) }, { merge: true });
  });
  return { recorded: true };
}

export async function removeExtensionUse(tx, id) {
  const seen = extensionUser(id);
  if (!(await tx.get(seen)).exists) return;
  tx.delete(seen);
  tx.set(usageStats, { uniqueUsers: FieldValue.increment(-1) }, { merge: true });
}
