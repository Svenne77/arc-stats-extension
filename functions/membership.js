import { db, HttpError, getAccount, sha, stamp, throttle, userDoc } from './platform.js';

const sequence = db.doc('internalConfig/membership');
export const isSupporter = account => account?.supporter === true || account?.arcPremium === true;
export const codePattern = /^[A-Za-z0-9_-]{12,128}$/;

export async function membershipFields(tx, account) {
  if (Number.isSafeInteger(account?.memberNumber) && account.memberNumber > 0) return {};
  const memberNumber = ((await tx.get(sequence)).get('lastMemberNumber') ?? 0) + 1;
  tx.set(sequence, { lastMemberNumber: memberNumber });
  return { memberNumber, createdAt: account?.createdAt ?? stamp() };
}

export async function membership(viewer) {
  return db.runTransaction(async tx => {
    const account = await getAccount(viewer, tx);
    const added = await membershipFields(tx, account);
    if (added.memberNumber) tx.update(userDoc(viewer.id), added);
    const number = added.memberNumber ?? account.memberNumber;
    return {
      supporter: isSupporter(account), id: `#${String(number).padStart(4, '0')}`,
      beta: number <= 100, joinedAt: (added.createdAt ?? account.createdAt)?.toMillis() ?? null,
    };
  });
}

export async function redeemSupporter(viewer, input) {
  const code = typeof input === 'string' ? input.trim() : '';
  if (!codePattern.test(code)) throw new HttpError(400, 'invalid_supporter_code');
  await throttle(viewer.id, 'supporter-redeem', [[60_000, 5], [86_400_000, 15]]);
  const voucher = db.collection('supporterCodes').doc(sha(code));
  const receipt = db.collection('redeemedSupporterCodes').doc(voucher.id);
  await db.runTransaction(async tx => {
    const account = await getAccount(viewer, tx);
    if (isSupporter(account)) return;
    const [available, used] = await tx.getAll(voucher, receipt);
    if (!available.exists || used.exists) throw new HttpError(404, 'invalid_supporter_code');
    tx.delete(voucher);
    tx.create(receipt, { redeemedAt: stamp() });
    tx.update(userDoc(viewer.id), { supporter: true, supporterSince: stamp() });
  });
  return membership(viewer);
}
