import { isSteamId, STEAM_ORIGIN } from '../functions/shared.js';
import { profileRoute } from './steam.js';

const config = ARC_CONFIG;
const SESSION = 'arcVerifiedSession';
const storage = chrome.storage.local;
// Some Chromium-based hosts (including Steam's CEF browser builds) expose
// chrome.storage.local without StorageArea.setAccessLevel. Keep worker startup
// compatible with those partial implementations; extension content scripts
// do not read the verified-session key.
let restricted = Promise.resolve();
try {
  if (typeof storage.setAccessLevel === 'function') {
    restricted = Promise.resolve(storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }));
  }
} catch {
  // An unsupported storage access-level API must not prevent worker startup.
}
const publicOps = new Set(['summary', 'leetify', 'steam', 'faceit', 'profile-extras', 'inventory', 'faceit-history']);
const cacheable = new Set(['leetify', 'steam', 'faceit']);
const privateOps = new Set(['session', 'existing-vote', 'vote', 'remove-vote', 'feedback', 'report',
  'moderation', 'resolve-report', 'delete-account', 'profile-settings', 'save-profile-settings',
  'bookmark-status', 'set-bookmark', 'bookmarks', 'membership', 'redeem-supporter']);
const inflight = new Map();
const usageRequests = new Map();
const cache = new Map();
const profileTabs = new Set();
let viewer;
let lastObservation = 0;
let generation = 0;
let storageQueue = Promise.resolve();
let authentication;
let refresh;

class RequestError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function request(url, options) {
  let response;
  try {
    response = await fetch(url, {
      ...options, credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(18_000),
    });
  } catch {
    throw new RequestError('temporarily_unavailable');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new RequestError(data?.error?.message ?? data?.error ?? (response.status === 401
      ? 'verification_required' : 'temporarily_unavailable'));
  }
  return data;
}

function api(action, body, token) {
  if (!config.origin) throw new RequestError('backend_unconfigured');
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const prefix = config.emulator ? 'api' : 'api/extension';
  return request(`${config.origin}/${prefix}/${action}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

async function statistics(action, target) {
  if (!isSteamId(target)) throw new RequestError('invalid_steam_id');
  const key = `${action}:${target}`;
  const stored = cache.get(key);
  if (stored?.expires > Date.now()) return stored.data;
  if (inflight.has(key)) return inflight.get(key);
  const load = api(action, { target }).then(data => {
    if (cacheable.has(action)) {
      if (cache.size >= 120) cache.delete(cache.keys().next().value);
      cache.set(key, { data, expires: Date.now() + (data.state === 'ok' ? 120_000 : 25_000) });
    }
    return data;
  }).finally(() => inflight.delete(key));
  inflight.set(key, load);
  return load;
}

function serialized(task) {
  const step = storageQueue.then(async () => {
    await restricted;
    return task();
  });
  storageQueue = step.catch(() => {});
  return step;
}

function observe({ id, at }, sender) {
  return serialized(async () => {
    if (id !== null && !isSteamId(id)) throw new RequestError('steam_state_unknown');
    if (typeof at !== 'number' || at > Date.now() + 1000 || at < Date.now() - 15_000) {
      throw new RequestError('steam_state_unknown');
    }
    if (at < lastObservation) return { current: viewer === id };
    lastObservation = at;
    const saved = (await storage.get(SESSION))[SESSION];
    const changed = viewer !== undefined && viewer !== id;
    if (changed || (saved && saved.id !== id)) {
      generation++;
      await storage.remove(SESSION);
      for (const tab of profileTabs) {
        if (tab !== sender.tab.id) chrome.tabs.sendMessage(tab, { event: 'arc-viewer-changed' }).catch(() => {});
      }
    }
    viewer = id;
    return { current: true };
  });
}

function requireCurrent(id, version = generation) {
  if (!isSteamId(id) || viewer !== id || version !== generation || Date.now() - lastObservation > 60_000) {
    throw new RequestError('steam_account_changed');
  }
}

async function firebaseToken(action, body, form = false) {
  if (config.emulator) {
    return request(`http://localhost:9099/${action}?key=${encodeURIComponent(config.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
      body: form ? new URLSearchParams(body) : JSON.stringify(body),
    });
  }
  const headers = { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' };
  return request(`${config.origin}/api/extension/auth/${action}`, {
    method: 'POST',
    headers,
    body: form ? new URLSearchParams(body) : JSON.stringify(body),
  });
}

async function saveSession(id, data, version) {
  return serialized(async () => {
    requireCurrent(id, version);
    const session = {
      id, token: data.idToken ?? data.id_token, refresh: data.refreshToken ?? data.refresh_token,
      expires: Date.now() + Number(data.expiresIn ?? data.expires_in) * 1000,
    };
    if (!session.token || !session.refresh) throw new RequestError('verification_required');
    await storage.set({ [SESSION]: session });
    return session;
  });
}

async function activeSession(id) {
  requireCurrent(id);
  await restricted;
  const saved = (await storage.get(SESSION))[SESSION];
  if (!saved || saved.id !== id) return null;
  if (saved.expires > Date.now() + 90_000) return saved;
  const version = generation;
  if (!refresh || refresh.version !== version) {
    const task = firebaseToken('securetoken.googleapis.com/v1/token', {
      grant_type: 'refresh_token', refresh_token: saved.refresh,
    }, true).then(data => {
      if (data.user_id !== id) throw new RequestError('steam_account_changed');
      return saveSession(id, data, version);
    });
    refresh = { task, version };
    task.finally(() => {
      if (refresh?.task === task) refresh = null;
    }).catch(() => {});
  }
  try {
    return await refresh.task;
  } catch (error) {
    if (['INVALID_REFRESH_TOKEN', 'TOKEN_EXPIRED', 'USER_DISABLED', 'USER_NOT_FOUND'].includes(error.code)) {
      await clearSession(id, version);
      return null;
    }
    throw error;
  }
}

function b64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

async function startVerification(id) {
  if (await activeSession(id)) return { verified: true };
  const version = generation;
  const verifier = b64(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const { authorizationUrl, state } = await api('steam/start', { expectedId: id, challenge, extensionId: chrome.runtime.id });
  const provider = new URL(authorizationUrl);
  if (provider.origin !== STEAM_ORIGIN || provider.pathname !== '/openid/login') throw new RequestError('verification_required');
  requireCurrent(id, version);
  if (typeof chrome.identity?.launchWebAuthFlow !== 'function' ||
      typeof chrome.identity?.getRedirectURL !== 'function') {
    throw new RequestError('steam_auth_unavailable');
  }
  let finalUrl;
  try {
    finalUrl = await chrome.identity.launchWebAuthFlow({
      url: provider.href, interactive: false, abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 6000,
    });
  } catch {
    requireCurrent(id, version);
    // Steam may require an explicit login or confirmation even when Community
    // already shows the signed-in profile. Retry in an interactive auth window.
    try {
      finalUrl = await chrome.identity.launchWebAuthFlow({ url: provider.href, interactive: true });
    } catch {
      requireCurrent(id, version);
      throw new RequestError('steam_session_unverified');
    }
  }
  requireCurrent(id, version);
  const result = new URL(finalUrl);
  if (`${result.origin}${result.pathname}` !== chrome.identity.getRedirectURL('steam') ||
      new URLSearchParams(result.hash.slice(1)).get('state') !== state) {
    throw new RequestError('steam_verification_mismatch');
  }
  return { state, verifier };
}

async function finishVerification(id, state, verifier) {
  requireCurrent(id);
  const version = generation;
  const { customToken } = await api('steam/exchange', { state, verifier });
  requireCurrent(id, version);
  const tokens = await firebaseToken('identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken',
    { token: customToken, returnSecureToken: true });
  // Verify session ownership via the backend before storing any tokens.
  const session = await api('session', {}, tokens.idToken);
  if (session.id !== id) throw new RequestError('steam_verification_mismatch');
  await saveSession(id, tokens, version);
  return { verified: true };
}

function clearSession(id, version) {
  return serialized(async () => {
    if (viewer === id && generation === version) await storage.remove(SESSION);
  });
}

async function privateAction(action, id, body) {
  const version = generation;
  const session = await activeSession(id);
  if (!session) throw new RequestError('verification_required');
  requireCurrent(id, version);
  try {
    const data = await api(action, body, session.token);
    requireCurrent(id, version);
    if (action === 'delete-account') await clearSession(id, version);
    return data;
  } catch (error) {
    if (error.code === 'verification_required') await clearSession(id, version);
    throw error;
  }
}

async function recordUsage(id) {
  requireCurrent(id);
  const version = generation;
  if (usageRequests.has(id)) return usageRequests.get(id);
  const cacheKey = 'arcUsage:' + id;
  const request = (async () => {
    const last = (await storage.get(cacheKey))[cacheKey];
    if (typeof last === 'number' && Date.now() - last < 86_400_000) return { recorded: true };
    requireCurrent(id, version);
    const result = await api('record-usage', { viewer: id });
    await storage.set({ [cacheKey]: Date.now() });
    return result;
  })().finally(() => usageRequests.delete(id));
  usageRequests.set(id, request);
  return request;
}

async function dispatch(message, sender) {
  const { action, viewerId: id, body = {} } = message;
  if (action === 'observe') return observe(body, sender);
  if (action === 'record-usage') return recordUsage(id);
  if (action === 'sponsor') return api(action, {});
  if (publicOps.has(action)) return statistics(action, body.target);
  if (action === 'inventory-prices') return api(action, { target: body.target, items: body.items });
  if (action === 'start-verification') {
    requireCurrent(id);
    if (authentication) throw new RequestError('verification_pending');
    authentication = startVerification(id);
    try {
      return await authentication;
    } finally {
      authentication = null;
    }
  }
  if (action === 'finish-verification') return finishVerification(id, body.state, body.verifier);
  if (privateOps.has(action)) return privateAction(action, id, body);
  throw new RequestError('not_found');
}

chrome.tabs.onRemoved.addListener(id => profileTabs.delete(id));
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0 || !sender.url) return false;
  const url = new URL(sender.url);
  if (url.origin !== STEAM_ORIGIN || !profileRoute.test(url.pathname) || !message?.action) return false;
  profileTabs.add(sender.tab.id);
  dispatch(message, sender).then(data => respond({ data }), error => respond({ error: error.code ?? 'temporarily_unavailable' }));
  return true;
});
