import { browserInventory } from './browser-inventory.js';
import { button, el, link, note, thumb } from './dom.js';
import { createEloChart } from './elo-chart.js';
import { errorMessage, mountReputation, openPersonal } from './reputation-ui.js';
import { renderStats } from './stats.js';
import { mountProfileToolbar } from './profile-toolbar.js';
import { sponsorShowcase } from './sponsor.js';
import { insertionPoint, liveViewer, profileRoute, resolveVanity, targetFromDom, viewerFromDom } from './steam.js';

const tabDefinitions = [['leetify', 'Leetify'], ['steam', 'CS2 Stats'], ['faceit', 'FACEIT'], ['reputation', 'Reputation']];
let account = viewerFromDom(document);
let lookup;
let reportedViewer;
let view;
let route = '';
let routeLookup;
let scheduled = false;
let usedPageIdentityFallback = false;

async function send(action, body, viewerId) {
  let response;
  try {
    response = await chrome.runtime.sendMessage({ action, body, viewerId });
  } catch {
    throw new Error('temporarily_unavailable');
  }
  if (!response || response.error) throw new Error(response?.error ?? 'temporarily_unavailable');
  return response.data;
}

function updateAccount(next) {
  const changed = account?.id !== next?.id;
  account = next;
  if (changed) view?.accountChanged();
}

function synchronizeAccount() {
  if (lookup) return lookup;
  const at = Date.now();
  const pageViewer = viewerFromDom(document);
  lookup = liveViewer().then(async result => {
    let detected = result.viewer;
    if (!detected && !result.signedOut && !usedPageIdentityFallback && pageViewer) {
      detected = pageViewer;
      usedPageIdentityFallback = true;
    }
    if (!detected && !result.signedOut) throw new Error('steam_state_unknown');
    const current = detected ?? null;
    updateAccount(current);
    const observation = await send('observe', { id: current?.id ?? null, at });
    if (!observation.current) throw new Error('steam_account_changed');
    return current;
  }).catch(error => {
    if (error.message === 'steam_state_unknown') {
      updateAccount(null);
      send('observe', { id: null, at: Date.now() }).catch(() => {});
    }
    throw error;
  }).finally(() => { lookup = null; });
  return lookup;
}

function watchAccount() {
  if (!view || document.hidden) return;
  synchronizeAccount().then(current => {
    const id = current?.id ?? null;
    if (id === reportedViewer) return;
    reportedViewer = id;
    if (!id) return;
    send('record-usage', {}, id).catch(() => {
      if (reportedViewer === id) reportedViewer = undefined;
    });
  }).catch(() => {});
}

function launch(target) {
  const root = el('div', 'profile_customization');
  const sponsor = sponsorShowcase();
  root.id = 'arc-stats';
  root.setAttribute('aria-label', 'Arc Stats');
  const header = el('div', 'profile_customization_header arc-header');
  const nav = el('div', 'arc-tabs');
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-label', 'Arc Stats');
  const voting = el('div', 'arc-voting');
  const main = el('div', 'profile_customization_block arc-body');
  const controls = new Map();
  const panels = new Map();
  const providerData = {};
  let active;
  let counts;
  let countsError;
  let countsVersion = 0;
  let privateVersion = 0;
  let personal;
  let destroyed = false;
  let requestedFaceitHistory = false;
  const eloChange = el('span', 'arc-elo-change');
  eloChange.setAttribute('role', 'status');
  const chart = createEloChart();
  const peakElo = note('');
  peakElo.hidden = true;
  let faceitWindow = 'all';
  let sponsorVersion = 0;
  let toolbar;

  const isOwn = () => account?.id === target;
  const context = {
    viewer: () => account,
    own: isOwn,
    summary: () => counts,
    summaryError: () => countsError,
    supporterRedeemed(member) {
      sponsorVersion++;
      sponsor.root.hidden = true;
      toolbar.supporterRedeemed(member);
    },
    setSummary(value) {
      countsVersion++;
      counts = value;
      countsError = null;
      updateVoting();
      reputation.updateOverview();
    },
    async secure(action, data = {}, allowSilentVerification = true) {
      const currentBefore = account?.id;
      const fresh = await synchronizeAccount();
      if (destroyed || (currentBefore && fresh?.id !== currentBefore)) throw new Error('steam_account_changed');
      if (!fresh) throw new Error('signed_out');
      const initialVersion = privateVersion;
      const id = fresh.id;
      const body = { ...data, target };
      let result;
      try {
        result = await send(action, body, id);
      } catch (error) {
        if (!allowSilentVerification || error.message !== 'verification_required') throw error;
        const verification = await send('start-verification', {}, id);
        const afterConsent = await synchronizeAccount();
        if (destroyed || privateVersion !== initialVersion || afterConsent?.id !== id) {
          throw new Error('steam_account_changed');
        }
        if (!verification.verified) await send('finish-verification', verification, id);
        if (destroyed || privateVersion !== initialVersion || account?.id !== id) throw new Error('steam_account_changed');
        result = await send(action, body, id);
      }
      if (destroyed || privateVersion !== initialVersion || account?.id !== id) throw new Error('steam_account_changed');
      return result;
    },
    openPersonal(trigger) {
      if (!isOwn() || personal?.open) return;
      personal = openPersonal(root, trigger, context, () => {
        privateVersion++;
        personal = null;
      });
    },
  };

  const types = ['positive', 'negative'];
  const countNodes = new Map();
  for (const type of types) {
    const control = button('', () => {
      selectTab('reputation', true);
      reputation.select(type);
    }, `arc-button arc-count arc-${type}`);
    const icon = thumb(type);
    const count = el('span');
    control.append(icon, count);
    countNodes.set(type, { control, count });
    voting.append(control);
  }
  const my = button('My reputation', event => context.openPersonal(event.currentTarget), 'arc-button arc-steam-button');
  voting.append(my);
  function updateVoting() {
    for (const [type, { control, count }] of countNodes) {
      const value = Number.isInteger(counts?.[type]) ? counts[type].toLocaleString() : '—';
      count.textContent = value;
      const readable = `${type === 'positive' ? 'Positive' : 'Negative'} reputation`;
      const countLabel = value === '—' ? 'count unavailable' : `${value} ${counts[type] === 1 ? 'vote' : 'votes'}`;
      control.setAttribute('aria-label', `${readable}, ${countLabel}`);
      control.title = isOwn() ? readable : !account ? 'Sign in to Steam to give reputation'
        : countsError ? errorMessage(countsError) : `Give ${type} reputation`;
      control.disabled = isOwn() || !account || Boolean(countsError);
      control.classList.toggle('arc-readonly', control.disabled);
    }
    my.hidden = !isOwn();
  }

  function selectTab(key, focus = false) {
    active = key;
    for (const [name, control] of controls) {
      control.setAttribute('aria-selected', String(name === key));
      control.tabIndex = name === key ? 0 : -1;
      panels.get(name).hidden = name !== key;
    }
    if (focus) controls.get(key).focus({ preventScroll: true });
    if (key === 'reputation') reputation.fetchExisting();
    if (key === 'faceit') loadFaceitHistory();
  }

  function loadFaceitHistory() {
    const faceit = providerData.faceit;
    if (requestedFaceitHistory || faceit?.state !== 'ok') return;
    requestedFaceitHistory = true;
    const showChange = change => {
      if (destroyed || !Number.isFinite(faceit.elo)) return;
      const net = change ? change.gained - change.lost : 0;
      eloChange.classList.toggle('arc-positive', net > 0);
      eloChange.classList.toggle('arc-negative', net < 0);
      if (!change) { eloChange.textContent = '14-day Elo unavailable'; return; }
      const signed = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero' });
      eloChange.textContent = '14d ' + signed.format(net) + ' Elo (' + signed.format(change.gained) + ' / ' + signed.format(-change.lost) + ')';
      eloChange.title = 'Net Elo, gained, and lost over the last 14 UTC calendar days';
    };
    if (faceit.noRecentMatches) showChange({ gained: 0, lost: 0 });
    else eloChange.textContent = 'Loading 14-day Elo…';
    chart.update('loading');
    send('faceit-history', { target }).then(({ peak, change14, state, daily }) => {
      if (destroyed) return;
      chart.update(state, daily);
      if (Number.isSafeInteger(peak)) {
        // A cached graph can briefly lag the current FACEIT profile. A current
        // rating is always a valid lower bound for an all-time peak, so avoid
        // showing a peak below the live rating while the history refreshes.
        const displayedPeak = Number.isSafeInteger(faceit.elo) ? Math.max(peak, faceit.elo) : peak;
        peakElo.textContent = 'Peak Elo: ' + displayedPeak.toLocaleString();
        peakElo.hidden = false;
      }
      if (faceit.noRecentMatches) return;
      const publishedMatchDay = faceit.lastMatchAt ? new Date(faceit.lastMatchAt).setUTCHours(0, 0, 0, 0) : 0;
      showChange(change14?.lastElo === faceit.elo && change14.lastAt >= publishedMatchDay ? change14 : null);
    }, () => {
      if (destroyed) return;
      chart.update('unavailable');
      requestedFaceitHistory = false;
      if (!faceit.noRecentMatches) showChange(null);
    });
  }

  function renderProvider(provider) {
    const panel = panels.get(provider);
    renderStats(panel, provider, providerData[provider], {
      faceitWindow,
      eloChange,
      selectFaceitWindow(value) {
        faceitWindow = value;
        renderProvider('faceit');
        panel.querySelector(`[data-window="${value}"]`)?.focus({ preventScroll: true });
      },
    });
    if (provider === 'faceit' && providerData.faceit?.state === 'ok') panel.append(peakElo, chart.root);
  }

  for (const [key, label] of tabDefinitions) {
    const control = button(label, () => selectTab(key), 'arc-tab');
    control.id = `arc-tab-${key}`;
    control.setAttribute('role', 'tab');
    control.setAttribute('aria-controls', `arc-panel-${key}`);
    const panel = el('section', 'arc-panel');
    panel.id = `arc-panel-${key}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', control.id);
    panel.tabIndex = 0;
    controls.set(key, control);
    panels.set(key, panel);
    nav.append(control);
    main.append(panel);
  }
  nav.addEventListener('keydown', event => {
    const keys = [...controls.keys()];
    const here = keys.indexOf(active);
    const index = {
      ArrowLeft: (here + keys.length - 1) % keys.length,
      ArrowRight: (here + 1) % keys.length,
      Home: 0, End: keys.length - 1,
    }[event.key];
    if (index === undefined) return;
    event.preventDefault();
    selectTab(keys[index], true);
  });

  const reputation = mountReputation(panels.get('reputation'), context);
  header.append(nav, voting);
  root.append(header, main);
  const credit = el('p', 'arc-credit', 'Made by ');
  credit.append(link('alex', 'https://cfg.dk/', ['cfg.dk']));
  root.append(credit);
  toolbar = mountProfileToolbar(root, target, context, async action => {
    const result = await send(action, { target });
    if (action === 'inventory' && result.state === 'rate_limited') {
      return browserInventory(target, items => send('inventory-prices', { target, items }));
    }
    return result;
  });
  updateVoting();
  reputation.sync();
  reputation.updateOverview();
  selectTab('leetify');

  async function refreshSponsor() {
    const version = ++sponsorVersion;
    sponsor.root.hidden = true;
    const id = account?.id;
    const viewer = id ? await send('profile-extras', { target: id }).catch(() => null) : null;
    if (destroyed || sponsorVersion !== version || viewer?.badge === 'premium') return;
    const { ad } = await send('sponsor', {}).catch(() => ({ ad: null }));
    if (destroyed || sponsorVersion !== version) return;
    sponsor.show(ad);
    sponsor.root.hidden = false;
  }
  refreshSponsor();

  for (const provider of ['leetify', 'steam', 'faceit']) {
    renderStats(panels.get(provider), provider);
    send(provider, { target }).then(data => data, error => ({
      state: error.message === 'backend_unconfigured' ? 'unconfigured' : 'unavailable',
    })).then(data => {
      if (destroyed) return;
      providerData[provider] = data;
      renderProvider(provider);
      if (provider === 'faceit') {
        toolbar.faceit(data);
        if (active === 'faceit') loadFaceitHistory();
      }
    });
  }
  const starting = countsVersion;
  send('summary', { target }).then(data => {
    if (!destroyed && starting === countsVersion) context.setSummary(data);
  }, error => {
    if (destroyed || starting !== countsVersion) return;
    countsError = error.message;
    updateVoting();
    reputation.updateOverview();
    reputation.sync();
  });

  return {
    root, sponsor: sponsor.root, target, toolbar,
    accountChanged() {
      this.suspendPrivate();
      updateVoting();
      reputation.sync();
      toolbar.refreshAccount();
      refreshSponsor();
      if (active === 'reputation') reputation.fetchExisting();
    },
    suspendPrivate() {
      privateVersion++;
      if (personal?.open) personal.close();
      toolbar.closeSettings();
    },
    destroy() {
      destroyed = true;
      chart.destroy();
      this.suspendPrivate();
      toolbar.destroy();
      root.remove();
      sponsor.root.remove();
    },
  };
}

function place() {
  const slot = insertionPoint(document);
  if (!view || !slot) return;
  view.toolbar.place();
  const { root, sponsor } = view;
  root.classList.toggle('arc-private-layout', Boolean(slot.privateLayout));
  sponsor.classList.toggle('arc-private-layout', Boolean(slot.privateLayout));
  if (root.parentNode === slot.parent && root.nextElementSibling === sponsor && sponsor.nextElementSibling === slot.before) return;
  slot.parent.insertBefore(root, slot.before);
  root.after(sponsor);
}

function reconcile() {
  scheduled = false;
  const path = location.pathname;
  if (route !== path) {
    route = path;
    routeLookup?.abort();
    routeLookup = null;
    view?.destroy();
    view = null;
  }
  if (!profileRoute.test(path) || !insertionPoint(document)) return;
  if (view) return place();
  if (document.getElementById('arc-stats')) return;
  const target = targetFromDom(document, path);
  if (target) {
    view = launch(target);
    place();
    watchAccount();
    return;
  }
  if (routeLookup) return;
  const lookup = new AbortController();
  routeLookup = lookup;
  resolveVanity(path, AbortSignal.any([lookup.signal, AbortSignal.timeout(6000)])).then(id => {
    if (!id || lookup.signal.aborted || path !== location.pathname || view) return;
    view = launch(id);
    place();
    watchAccount();
  }).catch(() => {});
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  setTimeout(reconcile, 35);
}

if (profileRoute.test(location.pathname)) {
  new MutationObserver(records => {
    if (records.some(({ target }) => !target.closest?.('#arc-stats, #arc-profile-tools, #arc-sponsor'))) schedule();
  }).observe(document.body, { childList: true, subtree: true });
  chrome.runtime.onMessage.addListener(message => {
    if (message?.event === 'arc-viewer-changed') {
      view?.suspendPrivate();
      watchAccount();
    }
  });
  window.addEventListener('focus', watchAccount);
  window.addEventListener('popstate', schedule);
  document.addEventListener('visibilitychange', watchAccount);
  setInterval(() => {
    if (route !== location.pathname) schedule();
    watchAccount();
  }, 30_000);
  reconcile();
}
