import { FACEIT_ELO_THRESHOLDS } from '../functions/shared.js';
import { el, note } from './dom.js';

const ratingFormat = new Intl.NumberFormat();
const changeFormat = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero' });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

export function createEloChart() {
  const root = el('section', 'arc-section arc-elo-chart');
  const title = el('h3', '', 'Daily FACEIT Elo');
  const status = note('');
  const details = el('div', 'arc-elo-chart-details');
  const reading = el('p', 'arc-elo-chart-reading');
  const graph = el('div', 'arc-elo-chart-grid');
  const axis = el('div', 'arc-elo-chart-axis');
  axis.setAttribute('aria-hidden', 'true');
  const ticks = Array.from({ length: 3 }, () => el('span'));
  axis.append(...ticks);
  const canvas = el('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'slider');
  canvas.setAttribute('aria-label', 'Daily FACEIT Elo date');
  canvas.setAttribute('aria-valuemin', '0');
  const context = canvas.getContext('2d');
  const dates = el('div', 'arc-elo-chart-dates');
  dates.setAttribute('aria-hidden', 'true');
  const firstDate = el('span');
  const lastDate = el('span');
  dates.append(firstDate, lastDate);
  const levels = el('div', 'arc-elo-chart-levels');
  const currentLevel = el('img', 'arc-elo-chart-level arc-elo-chart-current');
  const nextLevel = el('img', 'arc-elo-chart-level arc-elo-chart-next');
  const progress = el('progress', 'arc-elo-progress');
  progress.setAttribute('aria-label', 'FACEIT level progress on selected day');
  const remaining = el('span', 'arc-elo-chart-remaining');
  levels.append(currentLevel, progress, nextLevel, remaining);
  graph.append(axis, canvas, dates, levels);
  details.append(reading, graph);
  root.append(title, status, details);
  root.hidden = true;

  let days = [];
  let selected = 0;
  let minElo = 0;
  let maxElo = 1;
  const padding = 8;
  const observer = new ResizeObserver(draw);
  observer.observe(canvas);

  function draw() {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!context || !days.length || width <= 2 * padding || height <= 2 * padding) return;
    const density = Math.min(devicePixelRatio || 1, 3);
    const pixelWidth = Math.round(width * density);
    const pixelHeight = Math.round(height * density);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    context.setTransform(density, 0, 0, density, 0, 0);
    context.clearRect(0, 0, width, height);
    const style = getComputedStyle(canvas);
    const ink = style.color;
    const line = style.getPropertyValue('--arc-line');
    const chartWidth = width - padding * 2;
    const chartHeight = height - padding * 2;
    const first = days[0].at;
    const span = days.at(-1).at - first;
    const x = day => span ? padding + (day.at - first) / span * chartWidth : width / 2;
    const y = day => padding + (maxElo - day.elo) / (maxElo - minElo) * chartHeight;

    context.strokeStyle = line;
    context.lineWidth = 1;
    context.beginPath();
    for (const row of [padding, height / 2, height - padding]) {
      context.moveTo(padding, row);
      context.lineTo(width - padding, row);
    }
    const current = days[selected];
    const currentX = x(current);
    if (days.length > 1) {
      context.moveTo(currentX, padding);
      context.lineTo(currentX, height - padding);
    }
    context.stroke();

    context.strokeStyle = ink;
    context.lineWidth = 1.8;
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(x(days[0]), y(days[0]));
    for (let index = 1; index < days.length; index++) context.lineTo(x(days[index]), y(days[index]));
    context.stroke();
    context.fillStyle = ink;
    context.beginPath();
    context.arc(currentX, y(current), 3.5, 0, Math.PI * 2);
    context.fill();
  }

  function select(index) {
    selected = index;
    const day = days[index];
    const date = dateFormat.format(day.at);
    const elo = ratingFormat.format(day.elo) + ' Elo';
    const delta = index > 0 ? changeFormat.format(day.elo - days[index - 1].elo) : null;
    reading.textContent = date + ' · ' + elo + (delta === null ? '' : ' · ' + delta + ' vs previous recorded day');
    canvas.setAttribute('aria-valuenow', String(index));
    canvas.setAttribute('aria-valuetext', reading.textContent);
    const upperIndex = FACEIT_ELO_THRESHOLDS.findIndex(threshold => day.elo < threshold);
    const level = upperIndex === -1 ? FACEIT_ELO_THRESHOLDS.length : Math.max(1, upperIndex);
    const next = FACEIT_ELO_THRESHOLDS[level];
    setLevelIcon(currentLevel, level, 'Selected day FACEIT level');
    nextLevel.hidden = next === undefined;
    if (next === undefined) {
      progress.max = progress.value = 1;
      remaining.textContent = 'Maximum FACEIT level';
    } else {
      const from = FACEIT_ELO_THRESHOLDS[level - 1];
      progress.max = next - from;
      progress.value = Math.max(0, day.elo - from);
      setLevelIcon(nextLevel, level + 1, 'Next FACEIT level');
      remaining.textContent = ratingFormat.format(next - day.elo) + ' Elo to level ' + (level + 1);
    }
    progress.setAttribute('aria-valuetext', remaining.textContent);
    draw();
  }

  function setLevelIcon(icon, level, label) {
    const source = chrome.runtime.getURL('faceit-level-' + level + '.png');
    if (icon.src !== source) icon.src = source;
    icon.alt = label + ' ' + level;
    icon.title = icon.alt;
  }

  function selectFromPointer(event) {
    if (days.length < 2) return;
    const plot = canvas.getBoundingClientRect();
    if (plot.width <= 2 * padding) return;
    const fraction = Math.max(0, Math.min(1, (event.clientX - plot.left - padding) / (plot.width - 2 * padding)));
    const at = days[0].at + fraction * (days.at(-1).at - days[0].at);
    let low = 0;
    let high = days.length - 1;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (days[middle].at < at) low = middle;
      else high = middle;
    }
    const nearest = at - days[low].at <= days[high].at - at ? low : high;
    if (nearest !== selected) select(nearest);
  }

  canvas.addEventListener('keydown', event => {
    const index = {
      ArrowLeft: selected - 1, ArrowDown: selected - 1,
      ArrowRight: selected + 1, ArrowUp: selected + 1,
      Home: 0, End: days.length - 1,
    }[event.key];
    if (!days.length || !Number.isInteger(index)) return;
    event.preventDefault();
    select(Math.max(0, Math.min(days.length - 1, index)));
  });
  canvas.addEventListener('pointermove', event => {
    if (event.pointerType === 'mouse') selectFromPointer(event);
  });
  canvas.addEventListener('pointerdown', selectFromPointer);

  return {
    root,
    update(state, points = []) {
      root.hidden = false;
      days = points;
      const available = state === 'ok' && days.length > 0;
      details.hidden = !available;
      status.hidden = available;
      if (!available) {
        status.textContent = {
          loading: 'Loading daily Elo…',
          empty: 'No daily Elo records available.',
          ok: 'No daily Elo records available.',
          rate_limited: 'FACEIT Elo history has reached its request limit.',
        }[state] ?? 'Daily Elo is currently unavailable.';
        return;
      }
      let low = days[0].elo;
      let high = low;
      for (const { elo } of days) {
        low = Math.min(low, elo);
        high = Math.max(high, elo);
      }
      const margin = Math.max(10, Math.ceil((high - low) / 10));
      minElo = Math.max(0, Math.floor((low - margin) / 10) * 10);
      maxElo = Math.ceil((high + margin) / 10) * 10;
      for (const [index, value] of [maxElo, (maxElo + minElo) / 2, minElo].entries()) {
        ticks[index].textContent = ratingFormat.format(value);
      }
      firstDate.textContent = dateFormat.format(days[0].at);
      lastDate.textContent = days.length > 1 ? dateFormat.format(days.at(-1).at) : '';
      canvas.setAttribute('aria-valuemax', String(days.length - 1));
      select(days.length - 1);
    },
    destroy() {
      observer.disconnect();
    },
  };
}
