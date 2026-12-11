import { safeHttps } from '../functions/shared.js';

export function el(tag, className = '', value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

export function button(text, onClick, className = 'arc-button') {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

export function link(text, href, hosts, className = '') {
  const url = safeHttps(href, hosts);
  if (!url) return el('span', className, text);
  const node = el('a', className, text);
  node.href = url;
  node.target = '_blank';
  node.rel = 'noopener noreferrer';
  return node;
}

export function image(url, alt, className = '') {
  const node = el('img', className);
  node.src = url;
  node.alt = alt;
  node.loading = 'lazy';
  node.referrerPolicy = 'no-referrer';
  return node;
}

export function thumb(type) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `arc-thumb arc-${type}`);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M7 10v10M3 10h4l5-7a2 2 0 0 1 2 2v4h5a2 2 0 0 1 2 2.4l-1.6 7A2 2 0 0 1 17.5 20H3z');
  svg.append(path);
  return svg;
}

export function metrics(entries, className = '') {
  const list = el('dl', `arc-metrics ${className}`);
  for (const [label, value] of entries) {
    const item = el('div', /^Positive$/.test(label) ? 'arc-positive' : label === 'Negative' ? 'arc-negative' : '');
    item.append(el('dt', '', label), el('dd', '', typeof value === 'number'
      ? new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value) : value));
    list.append(item);
  }
  return list;
}

export function note(text, role = 'status') {
  const element = el('p', 'arc-note', text);
  element.setAttribute('role', role);
  return element;
}
