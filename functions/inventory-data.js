function valueInventory(items, prices) {
  let count = 0;
  let pricedCount = 0;
  let totalCents = 0;
  const groups = new Map();
  for (const { name, amount } of items) {
    count += amount;
    const cents = prices.get(name);
    if (cents === undefined) continue;
    pricedCount += amount;
    totalCents += amount * cents;
    const group = groups.get(name) ?? { name, cents, quantity: 0 };
    group.quantity += amount;
    groups.set(name, group);
  }
  const top = [...groups.values()].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name)).slice(0, 5);
  return { count, pricedCount, totalCents: pricedCount || count === 0 ? totalCents : null, top };
}

const classKey = item => `${item.classid}:${item.instanceid ?? '0'}`;

export async function loadSteamInventory(fetchPage) {
  const assets = new Map();
  const descriptions = new Map();
  const deadline = Date.now() + 9500;
  let reportedCount = 0;
  let totalKnown = false;
  let cursor;
  let complete = false;
  for (let page = 0; page < 4 && Date.now() < deadline; page++) {
    const params = { l: 'english', count: 1000 };
    if (cursor) params.start_assetid = cursor;
    try {
      const data = await fetchPage(params, Math.max(1, Math.min(6000, deadline - Date.now())));
      if (data?.success !== 1 || (!Array.isArray(data.assets) && data.total_inventory_count !== 0)) {
        throw new Error('Steam returned an invalid inventory page');
      }
      if (Number.isSafeInteger(data.total_inventory_count) && data.total_inventory_count >= 0) {
        reportedCount = data.total_inventory_count;
        totalKnown = true;
      }
      for (const entry of data.descriptions ?? []) {
        if (typeof entry.market_hash_name === 'string') descriptions.set(classKey(entry), entry.market_hash_name);
      }
      for (const asset of data.assets ?? []) {
        const amount = Number(asset.amount);
        if (typeof asset.assetid === 'string' && Number.isSafeInteger(amount) && amount > 0) {
          assets.set(asset.assetid, { key: classKey(asset), amount });
        }
      }
      if (!data.more_items) {
        complete = true;
        break;
      }
      if (!/^\d{1,20}$/.test(data.last_assetid ?? '') || data.last_assetid === cursor) break;
      cursor = data.last_assetid;
    } catch (error) {
      if (page === 0 || error.privateInventory) throw error;
      break;
    }
  }
  const items = [...assets.values()].map(({ key, amount }) => ({ name: descriptions.get(key), amount }));
  return { items, reportedCount, complete, totalKnown };
}

export function valuation(steam, prices, state = 'ok') {
  const { count: loadedCount, ...estimate } = valueInventory(steam.items, prices);
  const count = steam.complete ? loadedCount : steam.totalKnown ? Math.max(steam.reportedCount, loadedCount) : null;
  if (!steam.complete && !loadedCount) estimate.totalCents = null;
  return { state, count, loadedCount, incomplete: !steam.complete, ...estimate };
}

export function isPrivateInventory(data) {
  return [data?.code, data?.error, data?.message].some(value => typeof value === 'string' &&
    /(?:inventory[ _-]+(?:is[ _-]+)?private|private[ _-]+(?:profile|inventory)|permission to view this inventory)/i.test(value));
}

