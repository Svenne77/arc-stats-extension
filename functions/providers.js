import { db, faceitKey, HttpError, leetifyKey, stamp, steamKey, throttle, until } from './platform.js';
import { isPrivateInventory } from './inventory-data.js';
import { countAnalyzedProfile } from './analysis-count.js';
import { FACEIT_ELO_THRESHOLDS, faceitRecentStart, safeHttps, steamAvatar } from './shared.js';

const LEETIFY = 'https://api-public.cs-prod.leetify.com';
const FACEIT = 'https://open.faceit.com/data/v4';
const STEAM_API = 'https://api.steampowered.com';
const APP = 730;
const pending = new Map();
const limits = {
  leetify: [[60_000, 28], [86_400_000, 4700]],
  steam: [[60_000, 60], [86_400_000, 20_000]],
  faceit: [[60_000, 25], [86_400_000, 2500]],
};

const number = value => {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^-?\d+(?:\.\d+)?%?$/.test(value.trim()))) return null;
  const result = Number(String(value).replace('%', ''));
  return Number.isFinite(result) ? result : null;
};
const text = (value, limit = 80) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const divide = (left, right) => left !== null && right > 0 ? left / right : null;
const percentage = (left, right) => {
  const ratio = divide(left, right);
  return ratio === null ? null : ratio * 100;
};
const metrics = (...pairs) => pairs.filter(([, value]) => value !== null && value !== '' && value !== undefined);
const optional = promise => promise.catch(() => null);
const httpsLink = (path, hosts) => safeHttps(path, hosts);
const configured = key => Boolean(key && key !== 'disabled');
const count = value => {
  const parsed = number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
};

function sampleRate(rows, numerator, denominator) {
  let total = 0;
  let attempts = 0;
  for (const row of rows) {
    const hits = count(row[numerator]);
    const tries = count(row[denominator]);
    if (hits === null || tries === null || hits > tries) continue;
    total += hits;
    attempts += tries;
  }
  return percent(percentage(total, attempts));
}

function addedDate(seconds) {
  const timestamp = count(seconds);
  if (!timestamp || timestamp * 1000 > Date.now()) return null;
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(timestamp * 1000);
}

export async function upstreamJson(url, params, headers, timeout = 6000) {
  const endpoint = new URL(url);
  endpoint.search = new URLSearchParams(params);
  const response = await fetch(endpoint, { headers, signal: AbortSignal.timeout(timeout), redirect: 'error' });
  if (!response.ok) {
    const error = new HttpError(response.status, 'upstream');
    if (response.status === 403 || response.status === 404) {
      const body = await response.json().catch(() => null);
      error.privateInventory = isPrivateInventory(body);
    }
    const retry = response.headers.get('retry-after');
    const seconds = Number(retry);
    const wait = Number.isFinite(seconds) ? seconds : (Date.parse(retry) - Date.now()) / 1000;
    error.retryMs = Math.max(15_000, Math.min(86_400_000, wait * 1000 || 60_000));
    throw error;
  }
  return response.json();
}

const json = upstreamJson;

async function getSteamPlayer(id, key) {
  const { response } = await json(`${STEAM_API}/ISteamUser/GetPlayerSummaries/v2/`, { key, steamids: id });
  return response?.players?.find(player => player.steamid === id);
}

export async function steamIdentity(id) {
  const key = steamKey.value();
  if (!configured(key)) throw new HttpError(503, 'steam_verification_unconfigured');
  let player;
  try {
    player = await getSteamPlayer(id, key);
  } catch {
    throw new HttpError(503, 'steam_identity_unavailable');
  }
  const name = text(player?.personaname, 100);
  if (!name) throw new HttpError(503, 'steam_identity_unavailable');
  return { steamId: id, name, avatar: steamAvatar(player.avatarfull ?? player.avatarmedium), profileRefreshedAt: stamp() };
}

async function leetify(id, key) {
  const params = { steam64_id: id };
  const headers = { _leetify_key: key };
  const profile = await json(`${LEETIFY}/v3/profile`, params, headers);
  if (profile.steam64_id !== id) return { state: 'empty' };
  if (profile.privacy_mode === 'private' || profile.privacy_mode === 'hidden') return { state: 'private' };
  const { rating = {}, ranks = {}, recent_matches = [] } = profile;
  const aim = profile.stats ?? {};
  const played = number(profile.total_matches);
  const winRate = number(profile.winrate);
  const recent = recent_matches.slice(0, 6).map(match => [
    text(match.map_name?.replace(/^de_/, '')), text(match.outcome),
    Array.isArray(match.score) ? match.score.map(number).filter(v => v !== null).join('–') : '',
    number(match.leetify_rating) === null ? null : +(match.leetify_rating * 100).toFixed(2),
  ]);
  const matches = played > 0 ? await optional(json(`${LEETIFY}/v3/profile/matches`, params, headers)) : null;
  const samples = Array.isArray(matches) ? matches.slice(0, 20)
    .map(match => match.stats?.find(player => player.steam64_id === id)).filter(Boolean) : [];
  const withKD = samples.filter(row => number(row.total_kills) !== null && number(row.total_deaths) !== null);
  const sum = (rows, field) => rows.reduce((total, row) => total + Number(row[field]), 0);
  const adr = samples.map(row => number(row.dpr ?? row.adr)).filter(value => value !== null);
  const ttd = number(aim.reaction_time_ms);
  const preaim = number(aim.preaim);
  const hsRate = sampleRate(samples, 'total_hs_kills', 'total_kills');
  const hsKills = samples.map(row => count(row.total_hs_kills)).filter(value => value !== null);
  const competitive = Array.isArray(ranks.competitive) ? ranks.competitive.slice(0, 16)
    .filter(row => number(row.rank) > 0)
    .map(row => [text(row.map_name?.replace(/^de_/, '')), number(row.rank)]) : [];
  const data = metrics(
    ['Leetify Rating', number(ranks.leetify)], ['Aim', number(rating.aim)],
    ['Positioning', number(rating.positioning)], ['Utility', number(rating.utility)],
    ['Premier Rating', number(ranks.premier) > 0 ? number(ranks.premier) : null],
    ['Win rate', winRate === null ? null : `${(winRate * 100).toFixed(1)}%`],
    ['Tracked matches', played],
    ['Recent K/D', divide(sum(withKD, 'total_kills'), sum(withKD, 'total_deaths'))],
    ['Recent ADR', divide(adr.reduce((a, b) => a + b, 0), adr.length)],
    ['Time to damage', ttd === null ? null : `${Math.round(ttd)} ms`],
    ['Preaim', preaim === null ? null : `${preaim.toFixed(1)}°`],
    hsRate === null ? ['Recent HS kills', hsKills.length ? hsKills.reduce((a, b) => a + b, 0) : null] : ['Recent HS%', hsRate],
    ['Recent accuracy', sampleRate(samples, 'shots_hit_foe', 'shots_fired')],
    ['KAST', 'Unavailable'],
  );
  return {
    state: data.length || recent.length ? 'ok' : 'empty',
    metrics: data, recent, competitive, wingman: number(ranks.wingman) || null,
    link: `https://leetify.com/app/profile/${id}`,
  };
}

async function steam(id, key) {
  const [player, owned, recent, counters] = await Promise.allSettled([
    getSteamPlayer(id, key),
    json(`${STEAM_API}/IPlayerService/GetOwnedGames/v1/`, {
      key, steamid: id, include_played_free_games: '1', 'appids_filter[0]': APP,
    }),
    json(`${STEAM_API}/IPlayerService/GetRecentlyPlayedGames/v1/`, { key, steamid: id }),
    json(`${STEAM_API}/ISteamUserStats/GetUserStatsForGame/v2/`, { key, steamid: id, appid: APP }),
  ]);
  const games = owned.value?.response?.games;
  const game = games?.find(entry => entry.appid === APP);
  const recentGame = recent.value?.response?.games?.find(entry => entry.appid === APP);
  const values = counters.value?.playerstats?.stats;
  const stats = Object.fromEntries((values ?? []).map(row => [row.name, number(row.value)]));
  const kills = stats.total_kills ?? null;
  const publicProfile = player.value?.communityvisibilitystate === 3;
  if (player.value) await optional(countAnalyzedProfile(id));
  const data = metrics(
    ['Total playtime', hours(game?.playtime_forever ?? recentGame?.playtime_forever)],
    ['Last 2 weeks', hours(recentGame?.playtime_2weeks ?? game?.playtime_2weeks)],
    ['Recorded matches', stats.total_matches_played],
    ['Recorded wins', stats.total_matches_won],
    ['Recorded losses', stats.total_matches_lost],
    ['Recorded win rate', percent(percentage(stats.total_matches_won ?? null, stats.total_matches_played))],
    ['Recorded K/D', divide(kills, stats.total_deaths)],
    ['Recorded headshot kills', percent(percentage(stats.total_kills_headshot ?? null, kills))],
    ['Account registration date', publicProfile ? addedDate(player.value.timecreated) : null],
  );
  const detailsHidden = player.value && player.value.communityvisibilitystate !== 3;
  if (data.length) return {
    state: 'ok', metrics: data,
    legacyCounters: data.some(([label]) => label.startsWith('Recorded')),
  };
  if (detailsHidden) return { state: 'private' };
  if (Array.isArray(games) || Array.isArray(values)) return { state: 'empty' };
  const rateError = [player, owned, recent, counters].find(result => result.reason?.status === 429)?.reason;
  if (rateError) throw rateError;
  if (owned.status === 'fulfilled' && !games && counters.reason?.status === 403) return { state: 'restricted' };
  return { state: 'unavailable' };
}

function hours(minutes) {
  const value = number(minutes);
  return value === null ? null : `${(value / 60).toLocaleString('en', { maximumFractionDigits: 1 })} h`;
}

const percent = value => value === null ? null : `${value.toFixed(1)}%`;

function clutchRate(lifetime, type) {
  const played = count(lifetime[`Total ${type} Count`]);
  const wins = count(lifetime[`Total ${type} Wins`]);
  if (played === 0) return null;
  if (played !== null && wins !== null && wins <= played) return percent(percentage(wins, played));
  const rate = number(lifetime[`${type} Win Rate`]);
  return rate !== null && rate >= 0 && rate <= 1 ? percent(rate * 100) : null;
}

function faceitMatchWindow(rows) {
  const damage = rows.map(row => ({ hit: count(row.Damage), rounds: count(row.Rounds) }));
  const complete = damage.filter(row => row.hit !== null && row.rounds > 0);
  const utility = rows.map(row => ({ hit: count(row['Utility Damage']), rounds: count(row.Rounds) }))
    .filter(row => row.hit !== null && row.rounds > 0);
  const sum = (list, key) => list.reduce((total, row) => total + row[key], 0);
  const results = rows.map(row => number(row.Result)).filter(value => value === 0 || value === 1);
  const withKD = rows.map(row => ({ kills: count(row.Kills), deaths: count(row.Deaths) }))
    .filter(row => row.kills !== null && row.deaths !== null);
  const clutch = type => {
    const records = rows.map(row => ({
      wins: row[`${type}Wins`] ?? row[`${type} Wins`], attempts: row[`${type}Count`] ?? row[`${type} Count`],
    }));
    return sampleRate(records, 'wins', 'attempts');
  };
  return metrics(
    ['Matches', rows.length], ['Win rate', percent(percentage(results.filter(value => value === 1).length, results.length))],
    ['K/D', divide(sum(withKD, 'kills'), sum(withKD, 'deaths'))],
    ['Headshots', sampleRate(rows, 'Headshots', 'Kills')],
    ['ADR', divide(sum(complete, 'hit'), sum(complete, 'rounds'))],
    ['UDR (utility damage per round)', divide(sum(utility, 'hit'), sum(utility, 'rounds'))],
    ['Clutch 1v1', clutch('1v1')], ['Clutch 1v2', clutch('1v2')],
  );
}

async function faceit(id, key) {
  const headers = { Authorization: `Bearer ${key}` };
  const profile = await json(`${FACEIT}/players`, { game: 'cs2', game_player_id: id }, headers);
  const game = profile.games?.cs2;
  const name = text(profile.nickname);
  if (!game || !name || !profile.player_id || (game.game_player_id && game.game_player_id !== id)) return { state: 'empty' };
  const path = `${FACEIT}/players/${encodeURIComponent(profile.player_id)}`;
  const [stats, matches] = await Promise.all([
    optional(json(`${path}/stats/cs2`, {}, headers)),
    optional(json(`${path}/games/cs2/stats`, { limit: 30 }, headers)),
  ]);
  const lifetime = stats?.lifetime ?? {};
  const level = number(game.skill_level);
  const elo = number(game.faceit_elo);
  const next = Number.isInteger(level) && level > 0 ? FACEIT_ELO_THRESHOLDS[level] : null;
  const from = FACEIT_ELO_THRESHOLDS[level - 1];
  const rows = (matches?.items ?? []).flatMap(item => item.stats ? [item.stats] : []);
  const matchTimes = rows.map(row => count(row['Match Finished At']));
  const matchDatesKnown = Array.isArray(matches?.items) && matchTimes.length === matches.items.length
    && matchTimes.every(at => at !== null && at > 0 && at <= Date.now());
  const lastMatchAt = matchDatesKnown && matchTimes.length ? Math.max(...matchTimes) : null;
  const noRecentMatches = matchDatesKnown && (lastMatchAt === null || lastMatchAt < faceitRecentStart());
  return {
    state: 'ok', name, avatar: httpsLink(profile.avatar, ['faceit.com', 'faceit-cdn.net']),
    level, elo, lastMatchAt, noRecentMatches, progress: next && elo !== null ? { current: Math.max(from, Math.min(elo, next)), from, next } : null,
    link: `https://www.faceit.com/en/players/${encodeURIComponent(name)}`,
    metrics: metrics(
      ['Matches', number(lifetime.Matches)], ['Win rate', percent(number(lifetime['Win Rate %']))],
      ['K/D', number(lifetime['Average K/D Ratio'])],
      ['Headshots', percent(number(lifetime['Average Headshots %']))],
      ['ADR', number(lifetime['ADR'] ?? lifetime['Average ADR'])],
      ['Peak Elo', number(lifetime['Highest Elo'])],
      ['UDR (utility damage per round)', number(lifetime['Utility Damage per Round']) ??
        divide(number(lifetime['Total Utility Damage']), number(lifetime['Total Rounds with extended stats']))],
      ['Clutch 1v1', clutchRate(lifetime, '1v1')],
      ['Clutch 1v2', clutchRate(lifetime, '1v2')],
      ['Region', text(game.region)], ['Country', text(profile.country).toUpperCase()],
    ),
    windows: { 30: faceitMatchWindow(rows.slice(0, 30)), 5: faceitMatchWindow(rows.slice(0, 5)) },
    recent: rows.slice(0, 6).map(row => {
      const result = number(row?.Result);
      return [text(row?.Map), result === 1 ? 'win' : result === 0 ? 'loss' : '', text(row?.Score), null];
    }),
  };
}

const services = { steam: [steamKey, steam], leetify: [leetifyKey, leetify], faceit: [faceitKey, faceit] };

export async function provider(name, id) {
  const [secret, loader] = services[name];
  const key = secret.value();
  if (!configured(key)) return { state: 'unconfigured' };
  const cacheKey = `${name}-${id}`;
  if (pending.has(cacheKey)) return pending.get(cacheKey);
  const promise = readProvider(name, cacheKey, loader, id, key);
  pending.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    pending.delete(cacheKey);
  }
}

async function readProvider(name, cacheKey, loader, id, key) {
  const ref = db.collection('providerCache').doc(cacheKey);
  const cached = (await ref.get()).data();
  const schema = name === 'steam' ? 2 : undefined;
  if (cached?.expiresAt.toMillis() > Date.now() && cached.schema === schema && typeof cached.payload === 'string') {
    return JSON.parse(cached.payload);
  }
  const pause = db.collection('providerCache').doc(`cooldown-${name}`);
  if ((await pause.get()).data()?.expiresAt.toMillis() > Date.now()) return { state: 'rate_limited' };
  let result;
  let ttl = 5 * 60_000;
  try {
    await throttle('providers', name, limits[name]);
    result = await loader(id, key);
  } catch (error) {
    if (error.status === 429) {
      if (error.retryMs) await pause.set({ expiresAt: until(error.retryMs) });
      return { state: 'rate_limited' };
    }
    if (error.status === 404 && name !== 'steam') result = { state: 'missing' };
    else {
      result = { state: error.status === 403 && name === 'leetify' ? 'restricted' : 'unavailable' };
      ttl = 45_000;
    }
  }
  // Metric and match rows contain tuples. Store the API payload as JSON because Firestore disallows nested arrays.
  await ref.set({ ...(schema && { schema }), payload: JSON.stringify(result), expiresAt: until(ttl) });
  return result;
}
