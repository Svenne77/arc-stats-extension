import { REASONS, steamAvatar, steamProfile } from '../functions/shared.js';
import { button, el, image, link, metrics, note, thumb } from './dom.js';

const errorText = {
  backend_unconfigured: 'The Arc Stats backend is awaiting configuration.',
  invalid_extension: 'This Chrome extension ID is awaiting backend configuration.',
  steam_verification_unconfigured: 'Steam verification is awaiting backend configuration.',
  steam_auth_unavailable: 'This Steam browser cannot open the Steam sign-in window. Open your Steam Community profile in Chrome and try again.',
  steam_session_unverified: 'Steam needs you to sign in or confirm your account. Complete the Steam sign-in window, then try again.',
  steam_verification_mismatch: 'The account verified by Steam did not match the detected account.',
  steam_verification_expired: 'Steam verification expired. Try again.',
  steam_identity_unavailable: 'Steam could not provide your account details. Try again shortly.',
  steam_account_changed: 'Your Steam account changed. Try again from the profile.',
  steam_state_unknown: 'Arc Stats could not detect your Steam Community account. Sign in to Steam Community in this browser, then reload this profile.',
  signed_out: 'Sign in to Steam to give or manage feedback.',
  verification_pending: 'Arc Stats is checking your current Steam session.',
  verification_required: 'This action requires a verified Steam session.',
  rate_limited: 'You have made several requests recently. Try again shortly.',
  self_vote: 'You can only give reputation to other Steam profiles.',
  private_feedback: 'Only the verified recipient can open this feedback.',
  account_deleting: 'Your Arc Stats data deletion is in progress.',
  target_unavailable: 'This account is temporarily unavailable for voting.',
  feedback_missing: 'This feedback has been removed.',
  invalid_discord: 'Use a Discord username with 2–32 letters, numbers, underscores, or single periods.',
  invalid_profile_settings: 'Check the profile settings and try again.',
  bookmark_limit: 'You can save up to 200 profiles. Remove a bookmark to make room.',
};
export const errorMessage = code => errorText[code] ?? 'Arc Stats is temporarily unavailable. Try again shortly.';

export function reputationOverview(summary, personal) {
  const section = el('section', 'arc-overview');
  if (!summary) {
    section.append(note('Loading reputation…'));
    return section;
  }
  const { positive, negative, total } = summary;
  const percentage = total > 0 ? Math.round(positive / total * 100) : null;
  const entries = [['Positive', positive], ['Negative', negative], ['Total votes', total]];
  if (percentage !== null) {
    entries.push(['Positive share', `${percentage}%`]);
    if (personal) entries.push(['Positive / negative', `${positive} / ${negative}`]);
  }
  section.append(metrics(entries));
  if (!total) section.append(note('No reputation feedback yet.'));
  else {
    const meter = el('meter', 'arc-ratio');
    meter.min = 0;
    meter.max = total;
    meter.value = positive;
    meter.setAttribute('aria-label', `${positive} positive votes out of ${total}`);
    section.append(meter);
  }
  if (!personal) {
    const reasons = el('div', 'arc-reason-overview');
    for (const type of ['positive', 'negative']) {
      const top = Object.entries(summary[`${type}Reasons`] ?? {}).filter(([id]) => Object.hasOwn(REASONS[type], id))
        .sort((a, b) => b[1] - a[1] || REASONS[type][a[0]].localeCompare(REASONS[type][b[0]])).slice(0, 3);
      if (!top.length) continue;
      const group = el('div');
      group.append(el('h3', `arc-${type}`, type === 'positive' ? 'Top positive reasons' : 'Top negative reasons'));
      const list = el('ul');
      for (const [id, count] of top) {
        const row = el('li');
        row.append(el('span', '', REASONS[type][id]), el('strong', '', count.toLocaleString()));
        list.append(row);
      }
      group.append(list);
      reasons.append(group);
    }
    if (reasons.childElementCount) section.append(reasons);
    section.append(note('Reputation reflects subjective community opinions. Give feedback based on genuine play together.'));
  }
  return section;
}

export function mountReputation(panel, context) {
  const overview = el('div');
  const composer = el('div', 'arc-composer');
  panel.append(overview, composer);
  let existing;
  let type = null;
  let chosen = new Set();
  let status = '';
  let busy = false;
  let attempt = 0;
  let previousViewer;
  let existingRequest;
  let confirmed = false;

  function updateOverview() {
    overview.replaceChildren(context.summaryError()
      ? note(errorMessage(context.summaryError())) : reputationOverview(context.summary(), false));
  }

  function reset() {
    attempt++;
    previousViewer = context.viewer()?.id;
    existingRequest = undefined;
    existing = undefined;
    type = null;
    chosen.clear();
    busy = false;
    status = '';
    confirmed = false;
  }

  function select(next) {
    if (busy) return;
    if (next !== type) {
      type = next;
      chosen = new Set(existing?.type === type ? existing.reasons : []);
    }
    status = '';
    render();
  }

  async function fetchExisting() {
    if (existing !== undefined || existingRequest || !context.viewer() || context.own()) return;
    const version = attempt;
    existingRequest = context.secure('existing-vote', {}, false);
    try {
      const result = await existingRequest;
      if (attempt !== version) return;
      existing = result.vote;
      if (!chosen.size && existing?.type === type) chosen = new Set(existing.reasons);
      if (!busy) render();
    } catch {
      // This call is optional until the user chooses to manage or submit feedback.
    } finally {
      if (attempt === version) existingRequest = undefined;
    }
  }

  async function send(mode) {
    if (busy || (mode === 'save' && (!type || !chosen.size))) return;
    busy = true;
    status = mode === 'edit' ? 'Checking your existing feedback…' : 'Saving feedback…';
    const version = attempt;
    render();
    try {
      const unknown = existing === undefined;
      if (unknown || mode === 'edit') {
        existing = (await context.secure('existing-vote')).vote;
        if (attempt !== version) return;
      }
      if (mode === 'edit' || (unknown && existing)) {
        if (existing) {
          if (mode === 'edit' || !type) {
            type = existing.type;
            chosen = new Set(existing.reasons);
          }
          status = mode === 'edit' ? 'Update your reasons or remove your vote.'
            : 'You already voted on this profile. Confirm to replace your existing feedback.';
          confirmed = false;
        } else {
          status = 'You have no existing vote on this profile.';
        }
        return;
      }
      const action = mode === 'remove' ? 'remove-vote' : 'vote';
      const result = await context.secure(action, mode === 'remove' ? {} : { type, reasons: [...chosen] });
      if (attempt !== version) return;
      existing = result.vote;
      context.setSummary(result.summary);
      confirmed = true;
      status = mode === 'remove' ? 'Your feedback was removed.' : 'Your feedback was saved.';
      type = null;
      chosen.clear();
    } catch (error) {
      if (attempt === version) status = errorMessage(error.message);
    } finally {
      if (attempt === version) {
        busy = false;
        render();
        composer.querySelector('.arc-composer-status')?.focus({ preventScroll: true });
      }
    }
  }

  function render() {
    composer.replaceChildren();
    if (context.own()) {
      composer.append(button('My reputation', event => context.openPersonal(event.currentTarget), 'arc-button arc-steam-button'));
      return;
    }
    if (!context.viewer() || context.summaryError() === 'backend_unconfigured') {
      composer.append(note(context.summaryError() === 'backend_unconfigured'
        ? 'Voting is available once the Arc Stats backend is configured.'
        : 'Sign in to Steam Community in this browser, then reload this profile to give reputation.'));
      return;
    }
    const actions = el('div', 'arc-actions');
    for (const tone of ['positive', 'negative']) {
      const control = button(tone === 'positive' ? 'Positive' : 'Negative', () => select(tone), `arc-button arc-${tone}`);
      control.prepend(thumb(tone));
      control.setAttribute('aria-pressed', String(type === tone));
      control.disabled = busy;
      actions.append(control);
    }
    if (existing || (existing === undefined && !type)) {
      const manage = button('Manage my vote', () => send('edit'));
      manage.disabled = busy;
      actions.append(manage);
    }
    composer.append(actions);
    if (type) {
      const prompt = el('p', 'arc-note', 'Choose one to three reasons.');
      const chips = el('div', 'arc-chips');
      chips.setAttribute('role', 'group');
      chips.setAttribute('aria-label', 'Feedback reasons');
      const controls = el('div', 'arc-actions');
      const submit = button(existing ? 'Update feedback' : 'Submit feedback', () => send('save'), 'arc-button arc-primary');
      function updateReasons() {
        for (const tag of chips.children) {
          const pressed = chosen.has(tag.dataset.reason);
          tag.setAttribute('aria-pressed', String(pressed));
          tag.disabled = busy || (chosen.size >= 3 && !pressed);
        }
        submit.disabled = busy || !chosen.size;
      }
      for (const [id, label] of Object.entries(REASONS[type])) {
        const tag = button(label, () => {
          if (chosen.has(id)) chosen.delete(id);
          else if (chosen.size < 3) chosen.add(id);
          updateReasons();
        }, 'arc-button arc-chip');
        tag.dataset.reason = id;
        chips.append(tag);
      }
      controls.append(submit);
      if (existing) {
        const remove = button('Remove vote', () => send('remove'));
        remove.disabled = busy;
        controls.append(remove);
      }
      const cancel = button('Cancel', () => select(null));
      cancel.disabled = busy;
      controls.append(cancel);
      updateReasons();
      composer.append(prompt, chips, note('The recipient can see your Steam display name, profile picture, selected reasons, and submission date.'), controls);
    }
    if (status) {
      const message = note(status);
      message.classList.add('arc-composer-status');
      message.tabIndex = -1;
      if (confirmed) message.classList.add('arc-success');
      composer.append(message);
    }
  }

  return {
    sync() {
      if (previousViewer !== context.viewer()?.id) reset();
      render();
    },
    select,
    fetchExisting,
    updateOverview,
  };
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function feedbackCard(entry, reportVote) {
  const item = el('li', 'arc-feedback-card');
  const actor = link(entry.name, steamProfile(entry.voterId), ['steamcommunity.com'], 'arc-author');
  const avatar = steamAvatar(entry.avatar);
  if (avatar) actor.prepend(image(avatar, '', 'arc-avatar'));
  else {
    const placeholder = el('span', 'arc-avatar arc-avatar-placeholder', [...entry.name][0]?.toUpperCase() ?? '');
    placeholder.setAttribute('aria-hidden', 'true');
    actor.prepend(placeholder);
  }
  const description = el('div', 'arc-feedback-detail');
  const sign = el('strong', `arc-${entry.type}`, entry.type === 'positive' ? 'Positive' : 'Negative');
  const timestamp = new Date(entry.createdAt);
  const date = el('time', '', dateFormat.format(timestamp));
  date.dateTime = timestamp.toISOString();
  date.title = entry.createdAt === entry.updatedAt ? 'Submitted' : `Updated ${dateFormat.format(entry.updatedAt)}`;
  const caption = el('div', 'arc-feedback-caption');
  caption.append(sign, date);
  description.append(actor, caption, el('p', '', entry.reasons.map(reason => REASONS[entry.type]?.[reason] ?? 'Archived reason').join(' · ')));
  item.append(description);
  if (reportVote) {
    const report = button('Report feedback', async () => {
      report.disabled = true;
      try {
        await reportVote(entry.voterId);
        report.textContent = 'Reported';
      } catch {
        report.textContent = 'Retry report';
        report.disabled = false;
      }
    });
    item.append(report);
  }
  return item;
}

export function openPersonal(root, trigger, context, onClose) {
  const dialog = el('dialog', 'arc-dialog');
  dialog.setAttribute('aria-labelledby', 'arc-personal-heading');
  const surface = el('div', 'arc-dialog-surface');
  const heading = el('h2', '', 'My reputation');
  heading.id = 'arc-personal-heading';
  const header = el('header', 'arc-dialog-header');
  const close = button('Close', () => dialog.close(), 'arc-button arc-close');
  close.setAttribute('aria-label', 'Close my reputation');
  close.autofocus = true;
  header.append(heading, close);
  const body = el('div', 'arc-dialog-body');
  const totals = el('div');
  const filters = el('div', 'arc-actions');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', 'Filter feedback');
  const list = el('ul', 'arc-feedback');
  const status = note('Loading your feedback…');
  const controls = el('div', 'arc-actions arc-personal-controls');
  const more = button('Load more', () => load(false, false));
  more.hidden = true;
  body.append(note('Individual feedback is visible here only to you. Arc Stats moderators can review reported feedback.'),
    totals, filters, status, list, more, controls);
  surface.append(header, body);
  dialog.append(surface);
  root.append(dialog);
  let filter = 'all';
  let cursor = null;
  let request = 0;
  let pointerOutside = false;
  let moderation = false;

  dialog.addEventListener('pointerdown', event => { pointerOutside = event.target === dialog; });
  dialog.addEventListener('click', event => {
    if (pointerOutside && event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    request++;
    list.replaceChildren();
    onClose();
    trigger?.focus({ preventScroll: true });
    window.setTimeout(() => dialog.remove(), 180);
  }, { once: true });

  for (const [value, label] of [['all', 'All feedback'], ['positive', 'Positive'], ['negative', 'Negative']]) {
    const control = button(label, () => {
      moderation = false;
      filter = value;
      load(true, false);
    });
    control.dataset.filter = value;
    filters.append(control);
  }

  async function reviewReports() {
    moderation = true;
    const version = ++request;
    list.replaceChildren();
    more.hidden = true;
    status.hidden = false;
    status.textContent = 'Loading open reports…';
    try {
      const { items } = await context.secure('moderation');
      if (request !== version) return;
      status.textContent = items.length ? 'Open reports' : 'No open reports.';
      for (const review of items) {
        const item = review.vote ? feedbackCard(review.vote) : el('li', 'arc-feedback-card', 'Feedback was edited or removed.');
        const actions = el('div', 'arc-actions');
        for (const [action, label] of [['dismiss', 'Dismiss'], ['remove', 'Remove feedback']]) {
          if (action === 'remove' && !review.vote) continue;
          const resolve = button(label, async () => {
            for (const control of actions.children) control.disabled = true;
            try {
              await context.secure('resolve-report', { reportId: review.id, action });
              if (dialog.open && moderation) reviewReports();
            } catch (error) {
              status.textContent = errorMessage(error.message);
              for (const control of actions.children) control.disabled = false;
            }
          });
          actions.append(resolve);
        }
        item.append(actions);
        list.append(item);
      }
    } catch (error) {
      if (request === version) status.textContent = errorMessage(error.message);
    }
  }

  function accountActions(session) {
    if (controls.childElementCount) return;
    if (session?.moderator) controls.append(button('Moderate reports', reviewReports));
    controls.append(button('Delete Arc Stats data', event => {
      const start = event.currentTarget;
      const confirmGroup = el('div', 'arc-delete');
      const cancel = button('Keep my data', () => {
        confirmGroup.remove();
        start.hidden = false;
        start.focus();
      });
      const confirm = button('Permanently delete', async () => {
        confirm.disabled = true;
        try {
          await context.secure('delete-account');
          request++;
          totals.replaceChildren();
          list.replaceChildren();
          filters.hidden = true;
          more.hidden = true;
          controls.replaceChildren();
          status.hidden = false;
          status.textContent = 'Arc Stats data deletion was requested.';
          context.setSummary(null);
        } catch (error) {
          confirm.disabled = false;
          status.hidden = false;
          status.textContent = errorMessage(error.message);
        }
      }, 'arc-button arc-negative');
      confirmGroup.append(note('Remove feedback you sent and received, related reports, and your Arc Stats account data.'), cancel, confirm);
      start.hidden = true;
      controls.append(confirmGroup);
      cancel.focus();
    }));
  }

  async function load(reset, interactive) {
    const version = ++request;
    const oldCursor = reset ? null : cursor;
    if (reset) list.replaceChildren();
    more.disabled = true;
    status.hidden = false;
    status.textContent = 'Loading your feedback…';
    for (const control of filters.children) {
      control.setAttribute('aria-pressed', String(control.dataset.filter === filter));
    }
    try {
      const { items, cursor: next, summary } = await context.secure('feedback', { filter, cursor: oldCursor }, interactive);
      if (request !== version) return;
      cursor = next;
      context.setSummary(summary);
      totals.replaceChildren(reputationOverview(summary, true));
      for (const entry of items) list.append(feedbackCard(entry, voter => context.secure('report', { voter })));
      more.hidden = !cursor;
      status.hidden = list.childElementCount > 0;
      status.textContent = 'No feedback matches this filter.';
      if (interactive) {
        const session = await context.secure('session', {}, false);
        if (dialog.open) accountActions(session);
      }
    } catch (error) {
      if (request !== version) return;
      status.hidden = false;
      status.textContent = errorMessage(error.message);
      if (interactive) status.append(button('Try again', () => load(true, true)));
    } finally {
      if (request === version) more.disabled = false;
    }
  }

  dialog.showModal();
  load(true, true);
  return dialog;
}
