import { safeHttps } from '../functions/shared.js';
import { button, el, image, link, metrics, note } from './dom.js';

const titles = { steam: 'Steam', leetify: 'Leetify', faceit: 'FACEIT' };
const ranks = ['Unranked', 'Silver I', 'Silver II', 'Silver III', 'Silver IV', 'Silver Elite',
  'Silver Elite Master', 'Gold Nova I', 'Gold Nova II', 'Gold Nova III', 'Gold Nova Master',
  'Master Guardian I', 'Master Guardian II', 'Master Guardian Elite', 'Distinguished Master Guardian',
  'Legendary Eagle', 'Legendary Eagle Master', 'Supreme Master First Class', 'Global Elite'];

function message(state, provider) {
  const name = titles[provider];
  return {
    unconfigured: `${name} statistics will be available once the Arc Stats backend is configured.`,
    private: `${name} statistics are private for this player.`,
    restricted: `${name} did not share this player's statistics.`,
    empty: `No recorded ${provider === 'steam' ? 'CS2' : name} statistics were returned.`,
    rate_limited: `${name} has reached its request limit. Try again shortly.`,
    missing: provider === 'leetify' ? 'Leetify returned no public profile for this Steam account.'
      : 'FACEIT returned no linked CS2 account for this Steam profile.',
  }[state] ?? `${name} statistics are temporarily unavailable.`;
}

function recentMatches(rows, scores) {
  const section = el('section', 'arc-section');
  section.append(el('h3', '', 'Recent matches'));
  const items = el('ul', 'arc-matches');
  for (const [map, result, score, rating] of rows) {
    const outcome = { win: 'Win', loss: 'Loss', tie: 'Draw', draw: 'Draw' }[result] ?? '';
    const item = el('li', result === 'win' ? 'arc-positive' : outcome === 'Loss' ? 'arc-negative' : '');
    if (!map && !outcome && !score) continue;
    item.append(el('span', 'arc-result', outcome || 'Result unavailable'), el('span', '', map), el('strong', '', score));
    if (scores && Number.isFinite(rating)) item.append(el('span', 'arc-match-rating', `${rating > 0 ? '+' : ''}${rating}`));
    items.append(item);
  }
  section.append(items);
  return section;
}

function competitiveRanks(data) {
  const entries = [
    ['Wingman', ranks[data.wingman]],
    ...(data.competitive ?? []).map(([map, rank]) => [map, ranks[rank]]),
  ].filter(([, value]) => value !== undefined);
  if (!entries.length) return null;
  const section = el('section', 'arc-section');
  section.append(el('h3', '', 'Competitive ranks'), metrics(entries));
  return section;
}

function faceitHeader(data, eloChange) {
  const section = el('div', 'arc-faceit');
  const avatar = safeHttps(data.avatar, ['faceit.com', 'faceit-cdn.net']);
  if (avatar) section.append(image(avatar, '', 'arc-avatar'));
  const identity = el('div');
  identity.append(link(data.name, data.link, ['faceit.com'], 'arc-name'));
  const info = [data.level ? `Level ${data.level}` : '', Number.isFinite(data.elo) ? `${data.elo.toLocaleString()} Elo` : ''].filter(Boolean);
  if (info.length) {
    const rank = el('span', 'arc-faceit-rank', info.join(' · '));
    if (eloChange && Number.isFinite(data.elo)) rank.append(eloChange);
    identity.append(rank);
  }
  section.append(identity);
  if (data.progress) {
    const { current, from, next } = data.progress;
    const progress = el('progress', 'arc-elo-progress');
    progress.value = current - from;
    progress.max = next - from;
    progress.setAttribute('aria-label', 'Progress towards next FACEIT level');
    const group = el('div', 'arc-elo');
    group.append(progress, el('span', '', `${next - current} Elo to next level`));
    section.append(group);
  }
  return section;
}

function leetifyFooter(data) {
  const footer = el('div', 'arc-provider-links');
  const credit = link('', 'https://leetify.com/', ['leetify.com']);
  credit.append(image(chrome.runtime.getURL('leetify-badge.png'), 'Data Provided by Leetify', 'arc-leetify-logo'));
  footer.append(credit, link('View on Leetify', data.link, ['leetify.com']));
  return footer;
}

export function renderStats(parent, provider, data, { faceitWindow = 'all', eloChange, selectFaceitWindow } = {}) {
  parent.replaceChildren();
  if (!data) {
    parent.append(note(`Loading ${titles[provider]} statistics…`));
  } else if (data.state !== 'ok') {
    parent.append(note(message(data.state, provider)));
  } else {
    if (provider === 'faceit') {
      parent.append(faceitHeader(data, eloChange));
      const windows = el('div', 'arc-actions arc-faceit-windows');
      windows.setAttribute('role', 'group');
      windows.setAttribute('aria-label', 'FACEIT CS2 stats period');
      for (const [value, label] of [['all', 'All time'], ['30', '30 matches'], ['5', '5 matches']]) {
        const control = button(label, () => selectFaceitWindow(value), 'arc-button arc-steam-button');
        control.dataset.window = value;
        control.setAttribute('aria-pressed', String(faceitWindow === value));
        windows.append(control);
      }
      parent.append(windows);
    }
    const rows = provider === 'faceit' && faceitWindow !== 'all' ? data.windows?.[faceitWindow] : data.metrics;
    if (rows?.length) parent.append(metrics(rows));
    else if (provider === 'faceit' && faceitWindow !== 'all') parent.append(note('No CS2 match stats returned for this period.'));
    if (provider === 'steam' && data.legacyCounters) {
      parent.append(note('Steam’s recorded app statistics may include CS:GO activity.'));
    }
    const recent = provider === 'faceit' && faceitWindow === '5' ? data.recent?.slice(0, 5) : data.recent;
    if (recent?.length) parent.append(recentMatches(recent, provider === 'leetify'));
    if (provider === 'leetify') {
      const competitive = competitiveRanks(data);
      if (competitive) parent.append(competitive);
      parent.append(leetifyFooter(data));
    }
    if (provider === 'faceit') parent.append(link('View on FACEIT', data.link, ['faceit.com'], 'arc-provider-link arc-button arc-steam-button'));
  }
}
