import { profilePopover } from './profile-popover.js';
import { button, el, link, note } from './dom.js';

const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' });
const quantity = new Intl.NumberFormat();
const money = cents => usd.format(cents / 100);
const emptyStates = {
  hidden: 'The profile owner has hidden their inventory value.',
  private: 'This Steam inventory is private.',
  unconfigured: 'Inventory lookups are disabled in this environment.',
  rate_limited: 'Steam is temporarily rate-limiting inventory lookups.',
  unavailable: 'Inventory pricing is temporarily unavailable.',
  price_unavailable: 'CSFloat prices are temporarily unavailable.',
};

export function inventoryWidget() {
  const container = el('span', 'arc-inventory');
  const trigger = button('', () => toggle(), 'arc-profile-chip arc-inventory-trigger');
  const price = el('strong');
  const count = el('span', 'arc-inventory-count');
  trigger.append(el('span', '', 'Inventory'), price, count);
  const popover = el('div', 'arc-inventory-details');
  popover.id = 'arc-inventory-details';
  popover.setAttribute('role', 'region');
  popover.setAttribute('aria-label', 'CS2 inventory details');
  container.append(trigger, popover);
  const { close, reposition, toggle } = profilePopover(container, trigger, popover);

  function update(data) {
    price.textContent = data?.state === 'private' ? 'Private' : Number.isSafeInteger(data?.totalCents) ? money(data.totalCents) : '—';
    const countLabel = Number.isSafeInteger(data?.count) ? `${quantity.format(data.count)} ${data.count === 1 ? 'item' : 'items'}` : '';
    count.textContent = countLabel;
    count.hidden = !countLabel;
    trigger.setAttribute('aria-label', ['Inventory', price.textContent, countLabel].filter(Boolean).join(' '));
    trigger.title = `${data?.incomplete ? 'Partial CS2 inventory estimate' : 'CS2 inventory estimate'} · CSFloat`;
    const title = el('strong', 'arc-inventory-title', 'CS2 inventory');
    const header = el('header', 'arc-inventory-header');
    header.append(title);
    if (countLabel) header.append(el('span', 'arc-inventory-count', countLabel));
    const footer = el('p', 'arc-inventory-credit');
    footer.append('Calculated using ', link('CSFloat', 'https://csfloat.com/', ['csfloat.com']),
      ' · Lowest listing prices · USD');
    popover.replaceChildren(header);
    if (data?.state !== 'ok') popover.append(note(data ? (emptyStates[data.state] ?? emptyStates.unavailable) : 'Loading inventory…'));
    if (data?.top?.length) {
      const list = el('ol', 'arc-inventory-ranking');
      for (const item of data.top) {
        const row = el('li');
        row.append(el('span', '', item.quantity > 1 ? `${item.name} ×${quantity.format(item.quantity)}` : item.name),
          el('strong', '', money(item.cents)));
        list.append(row);
      }
      popover.append(el('p', 'arc-inventory-heading', 'Most valuable items'), list);
    }
    if (data?.incomplete) {
      popover.append(note('Steam returned part of the inventory. The estimate covers the items loaded.'));
    }
    const unpriced = (data?.loadedCount ?? data?.count) - data?.pricedCount;
    if (data?.state === 'ok' && unpriced > 0) {
      popover.append(note(`${quantity.format(unpriced)} ${unpriced === 1 ? 'item has' : 'items have'} no matching CSFloat listing.`));
    }
    popover.append(footer);
    if (popover.matches(':popover-open')) reposition();
  }

  update(null);
  return { container, update, close };
}
