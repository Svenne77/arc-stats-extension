import { gzipSync, gunzipSync } from 'node:zlib';
import { defineInt } from 'firebase-functions/params';
import { db, HttpError, sha, throttle, until } from './platform.js';
import { loadSteamInventory, valuation } from './inventory-data.js';
import { profileExtras } from './profile-tools.js';
import { upstreamJson } from './providers.js';
import { STEAM_ORIGIN } from './shared.js';

const priceFeed = 'https://csfloat.com/api/v1/listings/price-list';
const catalogTtl = 60 * 60_000;
const inventoryLimit = defineInt('ARC_STEAM_INVENTORY_DAILY_REQUEST_LIMIT', { default: 300 });
const catalogRef = db.collection('providerCache').doc('csfloat-direct-catalog');
const priceCooldown = db.collection('providerCache').doc('cooldown-csfloat-direct');
const steamCooldown = db.collection('providerCache').doc('cooldown-steam-inventory');
const running = new Map();
let activeCatalog;
let loadingCatalog;

async function coolingDown(ref) {
  return (await ref.get()).data()?.expiresAt.toMillis() > Date.now();
}

async function pauseOnRateLimit(error, ref) {
  if (error.status === 429 && error.retryMs) await ref.set({ expiresAt: until(error.retryMs) });
}

async function loadCatalog() {
  const cached = (await catalogRef.get()).data();
  const expiration = cached?.expiresAt.toMillis();
  if (expiration > Date.now() && cached.payload) {
    return { prices: new Map(JSON.parse(gunzipSync(cached.payload).toString('utf8'))), expiration };
  }

  if (await coolingDown(priceCooldown)) throw new Error('CSFloat is cooling down');
  await throttle('providers', 'csfloat-direct-catalog', [[60_000, 2]]);
  let rows;
  try {
    rows = await upstreamJson(priceFeed, {}, undefined, 5500);
  } catch (error) {
    await pauseOnRateLimit(error, priceCooldown);
    throw error;
  }
  if (!Array.isArray(rows)) throw new Error('CSFloat returned an invalid price list');
  const prices = new Map();
  for (const row of rows) {
    const { market_hash_name: name, min_price: cents, quantity } = row ?? {};
    if (typeof name !== 'string' || !name || !Number.isSafeInteger(cents) || cents < 1 || !(quantity > 0)) continue;
    if (!prices.has(name) || cents < prices.get(name)) prices.set(name, cents);
  }
  if (!prices.size) throw new Error('CSFloat returned an empty price list');

  const expiresAt = until(catalogTtl);
  const payload = gzipSync(JSON.stringify([...prices]));
  if (payload.length < 900_000) await catalogRef.set({ payload, expiresAt });
  return { prices, expiration: expiresAt.toMillis() };
}

async function getPrices(names) {
  const requested = new Set(names.filter(Boolean));
  if (!requested.size) return new Map();
  if (!(activeCatalog?.expiration > Date.now())) {
    loadingCatalog ??= loadCatalog().then(catalog => { activeCatalog = catalog; }).finally(() => { loadingCatalog = null; });
    await loadingCatalog;
  }
  const prices = new Map();
  for (const name of requested) {
    const quote = activeCatalog.prices.get(name);
    if (quote !== undefined) prices.set(name, quote);
  }
  return prices;
}

async function accountInventory(id) {
  const ref = db.collection('providerCache').doc(`inventory-csfloat-direct-${id}`);
  const cached = (await ref.get()).data();
  if (cached?.expiresAt.toMillis() > Date.now()) return JSON.parse(cached.payload);
  if (await coolingDown(steamCooldown)) return { state: 'rate_limited' };

  let steam;
  let result;
  let ttl = 15 * 60_000;
  try {
    steam = await loadSteamInventory(async (params, timeout) => {
      await throttle('providers', 'steam-inventory', [[60_000, 8], [86_400_000, inventoryLimit.value()]]);
      try {
        return await upstreamJson(`${STEAM_ORIGIN}/inventory/${id}/730/2`, params, undefined, timeout);
      } catch (error) {
        await pauseOnRateLimit(error, steamCooldown);
        throw error;
      }
    });
    const prices = await getPrices(steam.items.map(item => item.name));
    result = valuation(steam, prices);
    if (steam.complete === false) ttl = 60_000;
  } catch (error) {
    if (!steam && error.status === 429) return { state: 'rate_limited' };
    result = steam ? valuation(steam, new Map(), 'price_unavailable')
      : { state: error.privateInventory ? 'private' : 'unavailable' };
    ttl = 60_000;
  }
  await ref.set({ payload: JSON.stringify(result), expiresAt: until(ttl) });
  return result;
}

export async function inventory(id) {
  if (!(await profileExtras(id)).showInventory) return { state: 'hidden' };
  if (inventoryLimit.value() < 1) return { state: 'unconfigured' };
  if (running.has(id)) return running.get(id);
  const request = accountInventory(id).finally(() => running.delete(id));
  running.set(id, request);
  return request;
}

export async function inventoryPrices(id, names, ip) {
  if (!Array.isArray(names) || names.length > 4000 ||
      names.some(name => typeof name !== 'string' || name.trim().length === 0 || name.length > 240)) {
    throw new HttpError(400, 'invalid_inventory_items');
  }
  await throttle(`inventory-prices:${sha(ip ?? 'unknown')}`, 'quote', [[60_000, 12], [3_600_000, 60]]);
  if (!(await profileExtras(id)).showInventory) return { state: 'hidden' };
  if (inventoryLimit.value() < 1) return { state: 'unconfigured' };
  try {
    return { state: 'ok', prices: [...await getPrices(names)] };
  } catch {
    return { state: 'price_unavailable' };
  }
}
