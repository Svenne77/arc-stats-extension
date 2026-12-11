import { button, el, image, link, metrics, note } from './dom.js';
import { profilePopover } from './profile-popover.js';
import { inventoryWidget } from './inventory-ui.js';
import { openProfileSettings } from './profile-settings.js';
import { errorMessage } from './reputation-ui.js';

const icons = {
  bookmark: 'M6 3h12v18l-6-4-6 4z',
  settings: 'M10 3h4l.5 2.5 2 .8 2.2-1.4 2.8 2.8-1.4 2.2.8 2 2.1.5v4l-2.4.5-.8 2 1.4 2.2-2.8 2.8-2.2-1.4-2 .8-.5 2.1h-4l-.5-2.4-2-.8-2.2 1.4-2.8-2.8 1.4-2.2-.8-2L1 16v-4l2.4-.5.8-2-1.4-2.2 2.8-2.8 2.2 1.4 2-.8z',
};

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', name === 'settings' ? '0 1 24 28' : '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', icons[name]);
  svg.append(path);
  if (name === 'settings') {
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', '12');
    circle.setAttribute('cy', '14');
    circle.setAttribute('r', '3');
    svg.append(circle);
  }
  return svg;
}

function iconButton(name, label, action) {
  const control = button('', action, 'arc-profile-chip arc-icon-button');
  control.setAttribute('aria-label', label);
  control.title = label;
  control.append(icon(name));
  return control;
}

function badgePopover(container, trigger, id, label, content) {
  const popover = el('div', 'arc-inventory-details arc-badge-details');
  popover.id = id;
  popover.setAttribute('role', 'region');
  popover.setAttribute('aria-label', label);
  const header = el('header', 'arc-inventory-header');
  header.append(el('strong', 'arc-inventory-title', label));
  popover.append(header, content);
  container.append(trigger, popover);
  return profilePopover(container, trigger, popover);
}

export function mountProfileToolbar(root, target, context, request) {
  const toolbar = el('div', 'arc-profile-tools');
  toolbar.id = 'arc-profile-tools';
  toolbar.setAttribute('role', 'group');
  toolbar.setAttribute('aria-label', 'Arc Stats profile tools');
  const level = el('span', 'arc-profile-level');
  const inventory = inventoryWidget();
  const discord = el('span', 'arc-profile-chip arc-discord');
  const discordName = el('span');
  discord.title = 'Discord username shared by the profile owner';
  discord.append(image(chrome.runtime.getURL('discord.svg'), 'Discord', 'arc-discord-icon'), discordName);
  const memberSlot = el('span', 'arc-info-badge');
  const badge = button('', () => memberInfo.toggle(), 'arc-profile-chip arc-member');
  const badgeLogo = image(chrome.runtime.getURL('arc-badge.png'), 'ARC member', 'arc-member-logo');
  badge.append(badgeLogo);
  const memberInfo = badgePopover(memberSlot, badge, 'arc-member-details', 'Arc Stats member',
    note('This user has Arc Stats installed.'));
  const betaSlot = el('span', 'arc-info-badge');
  const beta = button('Beta', () => betaInfo.toggle(), 'arc-profile-chip arc-beta');
  const betaInfo = badgePopover(betaSlot, beta, 'arc-beta-details', 'Beta member',
    note('This user was one of the first 100 Arc Stats users.'));
  const trade = el('span', 'arc-profile-chip arc-profile-status', 'Open for Trading');
  const teammates = el('span', 'arc-profile-chip arc-profile-status', 'Looking for teammates');
  const bookmark = iconButton('bookmark', 'Bookmark profile', toggleBookmark);
  const settings = iconButton('settings', 'ARC profile settings', () => {
    if (!context.own() || settingsDialog?.open) return;
    closePopovers();
    settingsDialog = openProfileSettings(root, settings, context, () => extras, applyExtras, () => { settingsDialog = null; });
  });
  settings.setAttribute('aria-haspopup', 'dialog');
  const status = el('span', 'arc-profile-message');
  status.setAttribute('role', 'status');
  status.hidden = true;
  toolbar.append(memberSlot, betaSlot, level, inventory.container, discord, trade, teammates, bookmark, settings, status);
  for (const control of toolbar.children) control.hidden = true;
  let extras;
  let faceit;
  let levelInfo;
  let inventoryWanted;
  let inventoryRequest = 0;
  let bookmarkVersion = 0;
  let bookmarkWrite = false;
  let saved;
  let settingsDialog;
  let destroyed = false;

  function closePopovers() {
    inventory.close();
    memberInfo.close();
    betaInfo.close();
    levelInfo?.close();
  }

  function updateLevel() {
    levelInfo?.close();
    level.replaceChildren();
    level.hidden = faceit?.state !== 'ok' || !faceit.level;
    if (level.hidden) return;
    const anchor = link(String(faceit.level), faceit.link, ['faceit.com'], 'arc-profile-chip arc-faceit-badge');
    const { progress } = faceit;
    const percent = progress
      ? Math.max(0, Math.min(1, (progress.current - progress.from) / (progress.next - progress.from)))
      : Number(faceit.level >= 10);
    anchor.style.setProperty('--arc-level-progress', `${percent * 100}%`);
    const detail = `FACEIT level ${faceit.level}${Number.isFinite(faceit.elo) ? `, ${faceit.elo.toLocaleString()} Elo` : ''}` +
      (progress ? `, ${progress.next - progress.current} Elo to next level` : '');
    anchor.setAttribute('aria-label', detail);
    const rows = [['Current level', faceit.level], ['Current Elo', faceit.elo ?? 'Unavailable'],
      ['Elo to next level', progress ? progress.next - progress.current : faceit.level >= 10 ? 'Maximum level' : 'Unavailable']];
    levelInfo = badgePopover(level, anchor, 'arc-faceit-details', 'FACEIT level details', metrics(rows));
  }

  function applyExtras(data) {
    if (destroyed) return;
    extras = data;
    updateLevel();
    discord.hidden = !data.discord;
    discordName.textContent = data.discord ? `@${data.discord}` : '';
    memberSlot.hidden = !data.badge;
    if (memberSlot.hidden) memberInfo.close();
    const supporter = data.badge === 'premium';
    badge.classList.toggle('arc-member-supporter', supporter);
    badgeLogo.alt = supporter ? 'ARC Supporter' : 'ARC member';
    betaSlot.hidden = !data.beta;
    if (betaSlot.hidden) betaInfo.close();
    trade.hidden = !data.openForTrading;
    teammates.hidden = !data.lookingForTeammates;
    if (inventoryWanted === data.showInventory) return;
    inventoryWanted = data.showInventory;
    const version = ++inventoryRequest;
    inventory.container.hidden = !inventoryWanted;
    if (!inventoryWanted) {
      inventory.close();
      inventory.update(null);
      return;
    }
    inventory.update(null);
    request('inventory').then(result => {
      if (destroyed || version !== inventoryRequest) return;
      inventory.container.hidden = result.state === 'hidden';
      inventory.update(result);
    }, error => {
      if (!destroyed && version === inventoryRequest) {
        inventory.update({ state: error.message === 'backend_unconfigured' ? 'unconfigured' : 'unavailable' });
      }
    });
  }

  function updateBookmark() {
    const label = saved ? 'Remove profile bookmark' : 'Bookmark profile';
    bookmark.setAttribute('aria-label', label);
    bookmark.setAttribute('aria-pressed', String(Boolean(saved)));
    bookmark.title = label;
  }

  async function toggleBookmark() {
    if (bookmarkWrite || !context.viewer() || context.own()) return;
    bookmarkWrite = true;
    bookmark.disabled = true;
    status.hidden = true;
    const version = ++bookmarkVersion;
    try {
      if (saved === undefined) saved = (await context.secure('bookmark-status')).saved;
      if (version !== bookmarkVersion || destroyed) return;
      const name = document.querySelector('.persona_name .actual_persona_name')?.textContent?.trim() || target;
      const next = await context.secure('set-bookmark', { saved: !saved, name });
      if (version === bookmarkVersion) saved = next.saved;
    } catch (error) {
      if (version === bookmarkVersion) {
        status.hidden = false;
        status.textContent = errorMessage(error.message);
      }
    } finally {
      if (version === bookmarkVersion) {
        bookmarkWrite = false;
        bookmark.disabled = false;
        updateBookmark();
      }
    }
  }

  function refreshAccount() {
    const version = ++bookmarkVersion;
    bookmarkWrite = false;
    saved = undefined;
    status.hidden = true;
    bookmark.disabled = false;
    settings.hidden = !context.own();
    bookmark.hidden = !context.viewer() || context.own();
    updateBookmark();
    if (!bookmark.hidden) {
      context.secure('bookmark-status', {}, false).then(result => {
        if (version !== bookmarkVersion || destroyed) return;
        saved = result.saved;
        updateBookmark();
      }, () => {});
    }
  }

  request('profile-extras').then(applyExtras, () => applyExtras({ showFaceit: true, showInventory: true }));
  refreshAccount();
  return {
    place() {
      const row = document.querySelector('.profile_header .persona_name, .profile_header_centered_persona .persona_name');
      if (row && toolbar.parentElement !== row) row.append(toolbar);
    },
    faceit(data) {
      faceit = data;
      updateLevel();
    },
    refreshAccount,
    supporterRedeemed(member) {
      applyExtras({ ...extras, badge: 'premium', beta: member.beta });
    },
    closeSettings() {
      if (settingsDialog?.open) settingsDialog.close();
    },
    destroy() {
      destroyed = true;
      bookmarkVersion++;
      closePopovers();
      this.closeSettings();
      toolbar.remove();
    },
  };
}
