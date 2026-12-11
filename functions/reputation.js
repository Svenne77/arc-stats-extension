import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import {
  auth, db, getAccount, HttpError, randomKey, readLimit, requireId, sha, stamp, summaryDoc, until, userDoc, validateAccount,
} from './platform.js';
import { applyVote, emptySummary, isSteamId, isVoteType, validReasons } from './shared.js';
import { steamIdentity } from './providers.js';
import { removeExtensionUse } from './extension-usage.js';

const pageSize = 12;
const votes = id => summaryDoc(id).collection('votes');
const reports = db.collection('reports');

export async function summary(target) {
  return (await summaryDoc(target).get()).data() ?? emptySummary(target);
}

function voteView(vote) {
  if (!vote) return null;
  const { voterId, targetId, type, reasons, name, avatar, createdAt, updatedAt } = vote;
  return { voterId, targetId, type, reasons, name, avatar, createdAt: createdAt.toMillis(), updatedAt: updatedAt.toMillis() };
}

export async function existingVote(target, viewer) {
  if (target === viewer.id) throw new HttpError(403, 'self_vote');
  await getAccount(viewer);
  return { vote: voteView((await votes(target).doc(viewer.id).get()).data()) };
}

function commitVote(tx, target, voter, before, after, priorSummary, now) {
  const response = { ...applyVote(target, priorSummary, before, after), updatedAt: now };
  const ref = votes(target).doc(voter);
  if (after) tx.set(ref, after);
  else tx.delete(ref);
  tx.set(summaryDoc(target), response);
  return response;
}

export async function changeVote(target, viewer, body, removing) {
  if (target === viewer.id) throw new HttpError(403, 'self_vote');
  const { type, reasons } = body;
  const allowed = removing ? [] : ['type', 'reasons'];
  if (Object.keys(body).some(key => !allowed.includes(key)) ||
      (!removing && !validReasons(type, reasons))) throw new HttpError(400, 'invalid_vote');
  const sorted = removing ? [] : [...reasons].sort();
  const profile = await getAccount(viewer);
  let refreshed = null;
  if (!removing && profile.profileRefreshedAt?.toMillis() < Date.now() - 86_400_000) {
    refreshed = await steamIdentity(viewer.id).catch(() => null);
  }
  const voteRef = votes(target).doc(viewer.id);
  return db.runTransaction(async tx => {
    const [stored, existing, recipient, author] = await tx.getAll(
      summaryDoc(target), voteRef, userDoc(target), userDoc(viewer.id),
    );
    const account = validateAccount(author.data(), viewer);
    if (recipient.get('deleting')) throw new HttpError(409, 'target_unavailable');
    const before = existing.data();
    const unchanged = removing ? !before : before?.type === type && sorted.join(',') === before.reasons.join(',');
    if (unchanged) return { vote: voteView(before), summary: stored.data() ?? emptySummary(target) };
    const limits = await Promise.all([
      readLimit(tx, viewer.id, 'votes', 60_000, 8),
      readLimit(tx, viewer.id, 'votes', 86_400_000, 40),
    ]);
    const now = stamp();
    const snapshot = refreshed ?? account;
    const after = removing ? null : {
      voterId: viewer.id, targetId: target, type, reasons: sorted, name: snapshot.name, avatar: snapshot.avatar,
      createdAt: before?.createdAt ?? now, updatedAt: now,
    };
    for (const { ref, data } of limits) tx.set(ref, data);
    if (refreshed) tx.update(userDoc(viewer.id), refreshed);
    return {
      vote: voteView(after),
      summary: commitVote(tx, target, viewer.id, before, after, stored.data(), now),
    };
  });
}

export async function feedback(target, viewer, filter, cursor) {
  if (target !== viewer.id) throw new HttpError(403, 'private_feedback');
  await getAccount(viewer);
  let query = votes(target);
  if (isVoteType(filter)) query = query.where('type', '==', filter);
  else if (filter !== 'all') throw new HttpError(400, 'invalid_filter');
  query = query.orderBy('updatedAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
  if (cursor) {
    const parts = typeof cursor === 'string' ? /^(\d{13}):(\d{17})$/.exec(cursor) : null;
    if (!parts || !isSteamId(parts[2])) throw new HttpError(400, 'invalid_cursor');
    query = query.startAfter(Timestamp.fromMillis(Number(parts[1])), parts[2]);
  }
  const [results, totals] = await Promise.all([query.limit(pageSize + 1).get(), summary(target)]);
  const items = results.docs.slice(0, pageSize).map(doc => voteView(doc.data()));
  const last = items.at(-1);
  return { items, summary: totals, cursor: results.size > pageSize ? `${last.updatedAt}:${last.voterId}` : null };
}

export async function report(target, voter, viewer) {
  if (target !== viewer.id) throw new HttpError(403, 'private_feedback');
  requireId(voter);
  const ref = reports.doc(sha(`${target}:${voter}`));
  await db.runTransaction(async tx => {
    const [entry, previous, author] = await tx.getAll(votes(target).doc(voter), ref, userDoc(voter));
    await getAccount(viewer, tx);
    if (!entry.exists || author.get('deleting')) throw new HttpError(404, 'feedback_missing');
    const voteUpdatedAt = entry.get('updatedAt');
    if (previous.get('voteUpdatedAt')?.isEqual(voteUpdatedAt)) return;
    const limit = await readLimit(tx, viewer.id, 'reports', 86_400_000, 15);
    tx.set(limit.ref, limit.data);
    tx.set(ref, { targetId: target, voterId: voter, voteUpdatedAt, createdAt: stamp(), status: 'pending' });
  });
  return { reported: true };
}

async function requireModerator(viewer) {
  if (!viewer.moderator) throw new HttpError(403, 'moderator_required');
  await getAccount(viewer);
  if ((await auth.getUser(viewer.id)).customClaims?.arcModerator !== true) {
    throw new HttpError(403, 'moderator_required');
  }
}

export async function listReports(viewer) {
  await requireModerator(viewer);
  const { docs } = await reports.where('status', '==', 'pending').orderBy('createdAt', 'asc').limit(pageSize).get();
  return { items: await Promise.all(docs.map(async doc => {
    const { targetId, voterId, createdAt, voteUpdatedAt } = doc.data();
    const entry = (await votes(targetId).doc(voterId).get()).data();
    const vote = entry?.updatedAt.isEqual(voteUpdatedAt) ? voteView(entry) : null;
    return { id: doc.id, targetId, voterId, createdAt: createdAt.toMillis(), vote };
  })) };
}

export async function resolveReport(reportId, action, viewer) {
  await requireModerator(viewer);
  if (!/^[\w-]{43}$/.test(reportId) || !['dismiss', 'remove'].includes(action)) {
    throw new HttpError(400, 'invalid_report');
  }
  const ref = reports.doc(reportId);
  return db.runTransaction(async tx => {
    const data = (await tx.get(ref)).data();
    await getAccount(viewer, tx);
    if (data?.status !== 'pending') throw new HttpError(404, 'report_missing');
    const [entry, stored] = await tx.getAll(votes(data.targetId).doc(data.voterId), summaryDoc(data.targetId));
    const before = entry.data();
    const now = stamp();
    const remove = action === 'remove' && before?.updatedAt.isEqual(data.voteUpdatedAt);
    if (remove) commitVote(tx, data.targetId, data.voterId, before, null, stored.data(), now);
    tx.update(ref, { status: remove ? 'removed' : 'dismissed', resolvedAt: now });
    return { status: remove ? 'removed' : 'dismissed' };
  });
}

export async function requestDeletion(viewer) {
  const account = userDoc(viewer.id);
  const job = db.collection('deletionJobs').doc(viewer.id);
  await db.runTransaction(async tx => {
    const profile = (await tx.get(account)).data();
    if (profile?.generation !== viewer.generation) throw new HttpError(401, 'verification_required');
    if (profile.deleting) return;
    tx.update(account, { deleting: true });
    tx.create(job, { startedAt: stamp(), generation: viewer.generation });
  });
  return { deleting: true };
}

export async function deleteAccount(id, job) {
  const ref = db.collection('deletionJobs').doc(id);
  const account = userDoc(id);
  const lease = randomKey();
  const acquired = await db.runTransaction(async tx => {
    const [current, user] = await tx.getAll(ref, account);
    if (current.get('generation') !== job.generation || user.get('deleting') !== true) return false;
    if (current.get('leaseUntil')?.toMillis() > Date.now()) throw new Error('Deletion is already running');
    tx.update(ref, { lease, leaseUntil: until(600_000) });
    return true;
  });
  if (!acquired) return;
  try {
    await eraseAccountData(id);
    await db.runTransaction(async tx => {
      if ((await tx.get(ref)).get('lease') !== lease) return;
      await removeExtensionUse(tx, id);
      tx.delete(summaryDoc(id));
      tx.delete(ref);
      tx.delete(account);
    });
  } catch (error) {
    await db.runTransaction(async tx => {
      if ((await tx.get(ref)).get('lease') === lease) tx.update(ref, { leaseUntil: stamp() });
    });
    throw error;
  }
}

async function eraseAccountData(id) {
  async function purge(query, remove) {
    for (;;) {
      const { docs } = await query.limit(50).get();
      if (!docs.length) return;
      for (const doc of docs) await remove(doc.ref);
    }
  }
  async function purgeVote(voteRef) {
    const root = voteRef.parent.parent;
    await db.runTransaction(async tx => {
      const [entry, total] = await tx.getAll(voteRef, root);
      if (entry.exists) commitVote(tx, root.id, entry.id, entry.data(), null, total.data(), stamp());
    });
  }
  await purge(db.collectionGroup('votes').where('voterId', '==', id), purgeVote);
  await purge(votes(id), purgeVote);
  const remove = document => document.delete();
  await purge(reports.where('targetId', '==', id), remove);
  await purge(reports.where('voterId', '==', id), remove);
  await purge(db.collection('rateLimits').where('subject', '==', id), remove);
  await purge(db.collection('authFlows').where('expectedId', '==', id), remove);
  await purge(userDoc(id).collection('bookmarks'), remove);
  await Promise.all([
    ...['steam', 'leetify', 'faceit', 'faceit-history', 'commendations', 'cs2-profile', 'inventory',
      'inventory-csfloat', 'inventory-openskin-csfloat', 'inventory-csfloat-direct'].map(provider =>
      db.collection('providerCache').doc(`${provider}-${id}`).delete()),
    db.collection('faceitElo').doc(id).delete(),
  ]);
  try {
    await auth.deleteUser(id);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
}
