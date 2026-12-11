import { db, eloHistoryKey, throttle, until } from './platform.js';
import { faceitRecentStart } from './shared.js';
import { upstreamJson } from './providers.js';

const historyLimit = 900;
// Bump this whenever the normalized history semantics change. This forces old
// providerCache documents to be rebuilt instead of surfacing stale peak values.
const historySchema = 3;
const pending = new Map();
const cooldown = db.collection('providerCache').doc('cooldown-faceit-history');

function normalizeHistory(series) {
  if (!Array.isArray(series?.values) || !Array.isArray(series.dates)) return { state: 'empty', points: [] };
  const points = [];
  for (const [index, rawElo] of series.values.entries()) {
    const elo = typeof rawElo === 'number' ? rawElo : Number(rawElo);
    const date = series.dates[index];
    if (!Number.isSafeInteger(elo) || elo < 1 || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const at = Date.parse(date);
    if (Number.isFinite(at) && at <= Date.now()) points.push({ at, elo, order: series.indexes?.[index] ?? index });
  }
  if (!points.length) return { state: 'empty', points: [] };
  points.sort((a, b) => a.at - b.at || a.order - b.order);
  const start = faceitRecentStart();
  const baseline = points.findLastIndex(point => point.at < start);
  let change14 = null;
  if (baseline >= 0) {
    let gained = 0;
    let lost = 0;
    for (let index = baseline + 1; index < points.length; index++) {
      const change = points[index].elo - points[index - 1].elo;
      gained += Math.max(change, 0);
      lost += Math.max(-change, 0);
    }
    const latest = points.at(-1);
    change14 = { gained, lost, lastElo: latest.elo, lastAt: latest.at };
  }
  const daily = [];
  for (const { at, elo } of points) {
    if (daily.at(-1)?.at === at) daily.at(-1).elo = elo;
    else daily.push({ at, elo });
  }
  const high = points.reduce((best, point) => point.elo > best.elo ? point : best);
  // `graph_data.elo.max` is provider metadata and can describe a stale or
  // chart-level maximum. The player's all-time peak must come from the actual
  // dated observations returned by the provider.
  const peak = high.elo;
  const stride = Math.ceil(points.length / historyLimit);
  const sampled = points.filter((point, index) => index % stride === 0 || point === high || index === points.length - 1);
  return { state: 'ok', points: sampled.map(({ at, elo }) => ({ at, elo })), daily, peak, change14, sampled: stride > 1 };
}

async function load(id, key) {
  const cache = db.collection('providerCache').doc(`faceit-history-${id}`);
  const cached = (await cache.get()).data();
  if (cached?.schema === historySchema && cached.recentStart === faceitRecentStart() && cached.expiresAt.toMillis() > Date.now()) return JSON.parse(cached.payload);
  if ((await cooldown.get()).data()?.expiresAt.toMillis() > Date.now()) return { state: 'rate_limited', points: [] };
  let graph;
  try {
    await throttle('providers', 'faceit-history', [[60_000, 6], [86_400_000, 12]]);
    graph = await upstreamJson(`https://faceitanalyser.com/api/graph/${id}/cs2`, { key }, undefined, 9000);
  } catch (error) {
    if (error.status === 429) {
      if (error.retryMs) await cooldown.set({ expiresAt: until(error.retryMs) });
      return { state: 'rate_limited', points: [] };
    }
    return { state: error.status === 404 ? 'empty' : 'unavailable', points: [] };
  }
  const result = normalizeHistory(graph?.graph_data?.elo);
  await cache.set({ schema: historySchema, recentStart: faceitRecentStart(), payload: JSON.stringify(result), expiresAt: until(result.state === 'ok' ? 12 * 60 * 60_000 : 60 * 60_000) });
  return result;
}

export async function eloHistory(id) {
  const key = eloHistoryKey.value();
  if (!key || key === 'disabled') return { state: 'unconfigured', points: [] };
  if (pending.has(id)) return pending.get(id);
  const request = load(id, key).finally(() => pending.delete(id));
  pending.set(id, request);
  return request;
}
