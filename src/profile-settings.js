import { steamProfile } from '../functions/shared.js';
import { button, el, link, note } from './dom.js';
import { errorMessage } from './reputation-ui.js';

const flags = [
  ['showInventory', 'Show my CS2 inventory value'],
  ['showDiscord', 'Show my Discord username'],
  ['openForTrading', 'Open for Trading'],
  ['lookingForTeammates', 'Looking for teammates'],
];

export function openProfileSettings(root, trigger, context, getPublic, onSaved, onClose) {
  const dialog = el('dialog', 'arc-dialog arc-settings');
  dialog.setAttribute('aria-labelledby', 'arc-settings-title');
  const heading = el('h2', '', 'ARC profile settings');
  heading.id = 'arc-settings-title';
  const close = button('Close', () => dialog.close(), 'arc-button arc-close');
  close.setAttribute('aria-label', 'Close profile settings');
  close.autofocus = true;
  const header = el('header', 'arc-dialog-header');
  header.append(heading, close);
  const body = el('div', 'arc-dialog-body');
  const navigation = el('div', 'arc-actions arc-settings-navigation');
  const form = el('form');
  const saved = el('section', 'arc-settings-bookmarks');
  const supporter = el('form', 'arc-settings-fields');
  const memberStatus = note('');
  const codeLabel = el('label', 'arc-discord-label', 'Supporter redeem code');
  const code = el('input');
  code.type = 'text';
  code.autocomplete = 'off';
  code.spellcheck = false;
  code.maxLength = 128;
  code.required = true;
  codeLabel.append(code);
  const redeem = el('button', 'arc-button arc-primary', 'Redeem code');
  redeem.type = 'submit';
  supporter.append(memberStatus, codeLabel, redeem);
  const status = note('Loading profile settings…');
  const inputs = new Map();
  const divider = el('fieldset', 'arc-settings-fields');
  divider.append(el('legend', '', 'Public profile'));
  for (const [key, title] of flags) {
    const label = el('label', 'arc-settings-toggle');
    const input = el('input');
    input.type = 'checkbox';
    label.append(input, document.createTextNode(title));
    inputs.set(key, input);
    divider.append(label);
  }
  const discordLabel = el('label', 'arc-discord-label', 'Discord username');
  const discord = el('input');
  discord.type = 'text';
  discord.maxLength = 33;
  discord.placeholder = 'username';
  discord.autocomplete = 'off';
  discordLabel.append(discord);
  const privacy = el('p', 'arc-note', 'Trading status, teammate status, and a visible Discord username are public on your Steam profile.');
  const confirmation = el('p', 'arc-note', 'Saving public settings uses your current Steam session.');
  confirmation.hidden = true;
  const save = el('button', 'arc-button arc-primary', 'Save settings');
  save.type = 'submit';
  divider.append(discordLabel, privacy, confirmation, save);
  form.append(divider);
  form.hidden = true;
  saved.hidden = true;
  supporter.hidden = true;
  let request = 0;
  let before;
  const showProfile = button('Profile', () => show('profile'));
  const showBookmarks = button('Bookmarks', () => show('bookmarks'));
  const showSupporter = button('Redeem', () => show('supporter'));
  const tabs = [showProfile, showBookmarks, showSupporter];
  navigation.append(...tabs);
  body.append(navigation, status, form, saved, supporter);
  dialog.append(header, body);
  root.append(dialog);
  let pointerOutside = false;
  dialog.addEventListener('pointerdown', event => { pointerOutside = event.target === dialog; });
  dialog.addEventListener('click', event => {
    if (pointerOutside && event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    request++;
    form.reset();
    supporter.reset();
    saved.replaceChildren();
    onClose();
    trigger.focus({ preventScroll: true });
    window.setTimeout(() => dialog.remove(), 180);
  }, { once: true });

  function populateSettings(settings, verified) {
    before = settings;
    for (const [key, input] of inputs) {
      input.indeterminate = settings[key] === undefined;
      input.checked = settings[key] ?? false;
    }
    discord.value = settings.discord;
    confirmation.hidden = verified;
  }

  async function loadSettings(version) {
    try {
      const { settings } = await context.secure('profile-settings', {}, false);
      if (version === request && dialog.open) populateSettings(settings, true);
    } catch (error) {
      if (error.message !== 'verification_required') throw error;
      if (version !== request || !dialog.open) return;
      const fields = getPublic() ?? {};
      populateSettings({
        showInventory: fields.showInventory ?? true,
        showDiscord: fields.discord ? true : undefined,
        openForTrading: fields.openForTrading ?? false,
        lookingForTeammates: fields.lookingForTeammates ?? false,
        discord: fields.discord ?? '',
      }, false);
    }
  }

  async function show(section) {
    const version = ++request;
    const currentTab = { profile: showProfile, bookmarks: showBookmarks, supporter: showSupporter }[section];
    for (const tab of tabs) {
      tab.setAttribute('aria-pressed', String(currentTab === tab));
      tab.disabled = true;
    }
    status.hidden = false;
    status.textContent = 'Loading…';
    form.hidden = true;
    saved.hidden = true;
    supporter.hidden = true;
    try {
      if (section === 'profile') {
        await loadSettings(version);
        if (version !== request || !dialog.open) return;
        form.hidden = false;
      } else if (section === 'bookmarks') {
        const { items } = await context.secure('bookmarks');
        if (version !== request || !dialog.open) return;
        renderBookmarks(items);
        saved.hidden = false;
      } else {
        const member = await context.secure('membership', {}, false).catch(error => {
          if (error.message !== 'verification_required') throw error;
          return null;
        });
        if (version !== request || !dialog.open) return;
        showMembership(member);
        supporter.hidden = false;
      }
      status.hidden = true;
    } catch (error) {
      if (version === request && dialog.open) status.textContent = errorMessage(error.message);
    } finally {
      if (version === request && dialog.open) {
        for (const tab of tabs) tab.disabled = false;
      }
    }
  }

  function showMembership(member) {
    if (member) {
      const joined = member.joinedAt ? new Date(member.joinedAt).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';
      memberStatus.textContent = [member.supporter ? 'Supporter active' : 'ARC member', member.id,
        member.beta ? 'Beta' : '', joined ? `Joined ${joined}` : ''].filter(Boolean).join(' · ');
    } else {
      memberStatus.textContent = getPublic()?.badge === 'premium' ? 'Supporter active.'
        : 'Redeem your purchase code for a Supporter badge and ad-free profiles.';
    }
    const active = member?.supporter || getPublic()?.badge === 'premium';
    codeLabel.hidden = Boolean(active);
    redeem.hidden = Boolean(active);
  }

  supporter.addEventListener('submit', async event => {
    event.preventDefault();
    const version = request;
    redeem.disabled = true;
    for (const tab of tabs) tab.disabled = true;
    try {
      const member = await context.secure('redeem-supporter', { code: code.value });
      context.supporterRedeemed(member);
      if (version !== request || !dialog.open) return;
      code.value = '';
      showMembership(member);
      status.hidden = true;
    } catch (error) {
      if (version === request && dialog.open) {
        status.hidden = false;
        status.textContent = error.message === 'invalid_supporter_code' ? 'This code is invalid or has already been used.' : errorMessage(error.message);
      }
    } finally {
      if (version === request && dialog.open) {
        redeem.disabled = false;
        for (const tab of tabs) tab.disabled = false;
      }
    }
  });

  function renderBookmarks(items) {
    const rows = el('ul', 'arc-bookmarks-list');
    const empty = note('You have no bookmarks.');
    empty.hidden = items.length > 0;
    for (const entry of items) {
      const row = el('li');
      const remove = button('Remove', async () => {
        remove.disabled = true;
        try {
          await context.secure('set-bookmark', { bookmarkTarget: entry.id, saved: false });
          row.remove();
          empty.hidden = rows.childElementCount > 0;
        } catch (error) {
          status.hidden = false;
          status.textContent = errorMessage(error.message);
          remove.disabled = false;
        }
      });
      remove.setAttribute('aria-label', `Remove bookmark for ${entry.name}`);
      row.append(link(entry.name, steamProfile(entry.id), ['steamcommunity.com']), remove);
      rows.append(row);
    }
    saved.replaceChildren(empty, rows);
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const version = request;
    const settings = {};
    if (discord.value !== before.discord) settings.discord = discord.value;
    for (const [key, input] of inputs) {
      if (!input.indeterminate && input.checked !== before[key]) settings[key] = input.checked;
    }
    if (!Object.keys(settings).length) {
      status.hidden = false;
      status.textContent = 'No changes to save.';
      return;
    }
    divider.disabled = true;
    for (const tab of tabs) tab.disabled = true;
    status.hidden = false;
    status.textContent = 'Saving settings…';
    try {
      const result = await context.secure('save-profile-settings', { settings });
      if (version !== request || !dialog.open) return;
      populateSettings(result.settings, true);
      onSaved(result.public);
      status.textContent = 'Profile settings saved.';
    } catch (error) {
      if (version === request && dialog.open) status.textContent = errorMessage(error.message);
    } finally {
      if (version === request && dialog.open) {
        divider.disabled = false;
        for (const tab of tabs) tab.disabled = false;
      }
    }
  });

  dialog.showModal();
  show('profile');
  return dialog;
}
