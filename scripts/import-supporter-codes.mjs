import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const [projectId, file] = process.argv.slice(2);
if (!/^[a-z][a-z0-9-]{4,29}$/.test(projectId ?? '') || !file) {
  throw new Error('Usage: node scripts/import-supporter-codes.mjs FIREBASE_PROJECT_ID CODE_FILE');
}
const codes = new Set((await readFile(file, 'utf8')).replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean));
if (!codes.size || [...codes].some(code => !/^[A-Za-z0-9_-]{12,128}$/.test(code))) {
  throw new Error('Provide one code per line using 12–128 letters, digits, underscores, or hyphens.');
}
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { applicationDefault, initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const db = getFirestore(initializeApp({ credential: applicationDefault(), projectId }));
let added = 0;
for (const code of codes) {
  const hash = createHash('sha256').update(code).digest('base64url');
  const voucher = db.collection('supporterCodes').doc(hash);
  const used = db.collection('redeemedSupporterCodes').doc(hash);
  const created = await db.runTransaction(async tx => {
    const [current, consumed] = await tx.getAll(voucher, used);
    if (current.exists || consumed.exists) return false;
    tx.create(voucher, { createdAt: Timestamp.now() });
    return true;
  });
  if (created) added++;
}
console.log(`Imported ${added} supporter codes. Skipped ${codes.size - added} existing or redeemed codes.`);
