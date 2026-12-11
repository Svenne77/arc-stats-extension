import { isPrivateInventory, loadSteamInventory, valuation } from '../functions/inventory-data.js';
import { STEAM_ORIGIN } from '../functions/shared.js';

export async function browserInventory(target, quote) {
  let inventory;
  try {
    inventory = await loadSteamInventory(async (params, timeout) => {
      const url = new URL(`/inventory/${target}/730/2`, STEAM_ORIGIN);
      url.search = new URLSearchParams(params);
      const response = await fetch(url, {
        credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(timeout),
      });
      const data = await response.json().catch(() => null);
      if (response.ok) return data;
      const error = new Error('Steam inventory request failed');
      error.status = response.status;
      error.privateInventory = isPrivateInventory(data);
      throw error;
    });
  } catch (error) {
    return { state: error.privateInventory ? 'private' : error.status === 429 ? 'rate_limited' : 'unavailable' };
  }

  const names = [...new Set(inventory.items.map(item => item.name).filter(Boolean))];
  if (!names.length) return valuation(inventory, new Map());
  const result = await quote(names).catch(() => ({ state: 'price_unavailable' }));
  if (result.state === 'ok') return valuation(inventory, new Map(result.prices));
  if (result.state === 'hidden' || result.state === 'unconfigured') return { state: result.state };
  return valuation(inventory, new Map(), 'price_unavailable');
}
