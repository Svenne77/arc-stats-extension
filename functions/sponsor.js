import { db } from './platform.js';
import { safeHttps } from './shared.js';

const field = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

export async function activeSponsor() {
  const ad = (await db.doc('publicConfig/sponsor').get()).data();
  if (ad?.active !== true) return { ad: null };
  const title = field(ad.title, 80);
  const description = field(ad.description, 280);
  const buttonLabel = field(ad.buttonLabel, 35);
  const buttonUrl = safeHttps(ad.buttonUrl);
  const logoUrl = safeHttps(ad.logoUrl);
  if (!title || !description || !buttonLabel || !buttonUrl || (!logoUrl && ad.demo !== true)) return { ad: null };
  return { ad: { title, description, buttonLabel, buttonUrl, logoUrl, demo: ad.demo === true } };
}
