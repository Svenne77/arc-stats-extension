import { el, image, link } from './dom.js';

const brand = text => text.replace(/\bArc Stats\b/gi, 'Arc Stats');

export function sponsorShowcase() {
  const root = el('section', 'profile_customization');
  root.id = 'arc-sponsor';
  root.hidden = true;
  root.setAttribute('aria-labelledby', 'arc-sponsor-title');
  const header = el('div', 'profile_customization_header');
  const heading = el('h2', '', 'Arc Sponsor');
  heading.id = 'arc-sponsor-title';
  header.append(heading);
  const body = el('div', 'profile_customization_block arc-sponsor-body');
  root.append(header, body);

  function show(ad) {
    body.replaceChildren();
    if (!ad) {
      body.append(el('strong', '', 'This could be your ad.'), el('p', '', 'Sponsor a spot on Arc Stats.'));
      return;
    }

    const logo = image(ad.logoUrl ?? chrome.runtime.getURL('arc-icon.png'), '', 'arc-sponsor-logo');
    const copy = el('div', 'arc-sponsor-copy');
    if (ad.demo) copy.append(el('span', 'arc-sponsor-demo', 'Demo ad'));
    copy.append(el('h3', '', brand(ad.title)), el('p', '', brand(ad.description)));
    const action = ad.demo
      ? link('Visit Arc Stats', 'https://arcstatistics.xyz', undefined, 'arc-sponsor-action arc-steam-button')
      : link(brand(ad.buttonLabel), ad.buttonUrl, undefined, 'arc-sponsor-action arc-glass-action');
    body.append(logo, copy, action);
  }

  return { root, show };
}
