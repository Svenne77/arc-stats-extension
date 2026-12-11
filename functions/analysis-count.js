import { db, stamp } from './platform.js';

export async function countAnalyzedProfile(id) {
  const seen = db.collection('analyzedProfiles').doc(id);
  if ((await seen.get()).exists) return;
  const stats = db.doc('publicStats/usage');
  await db.runTransaction(async tx => {
    const [existing, totals] = await tx.getAll(seen, stats);
    if (existing.exists) return;
    tx.create(seen, { firstAnalyzedAt: stamp() });
    tx.set(stats, { profilesAnalyzed: (totals.get('profilesAnalyzed') ?? 0) + 1 }, { merge: true });
  });
}
