export function profilePopover(container, trigger, popover) {
  trigger.setAttribute('aria-controls', popover.id);
  trigger.setAttribute('aria-expanded', 'false');
  popover.setAttribute('popover', 'manual');
  let pinned = false;
  let pendingClose;
  let events;

  function reposition() {
    const box = trigger.getBoundingClientRect();
    if (box.bottom <= 0 || box.top >= innerHeight) {
      close();
      return;
    }
    const panel = popover.getBoundingClientRect();
    const left = Math.max(8, Math.min(box.left, innerWidth - panel.width - 8));
    const above = box.bottom + panel.height + 8 > innerHeight && box.top > panel.height + 8;
    popover.style.left = `${left}px`;
    popover.style.top = `${above ? box.top - panel.height - 4 : box.bottom + 4}px`;
  }

  function open() {
    clearTimeout(pendingClose);
    if (container.hidden || !container.isConnected || events) return;
    popover.showPopover();
    trigger.setAttribute('aria-expanded', 'true');
    container.classList.add('arc-popover-open');
    events = new AbortController();
    const { signal } = events;
    reposition();
    window.addEventListener('resize', reposition, { signal });
    document.addEventListener('scroll', reposition, { capture: true, passive: true, signal });
    document.addEventListener('pointerdown', event => {
      if (!container.contains(event.target)) close();
    }, { signal });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      const restore = popover.contains(document.activeElement);
      if (restore) trigger.focus({ preventScroll: true });
      close();
    }, { signal });
  }

  function close() {
    clearTimeout(pendingClose);
    pinned = false;
    if (!events) return;
    events.abort();
    events = null;
    if (popover.matches(':popover-open')) popover.hidePopover();
    trigger.setAttribute('aria-expanded', 'false');
    container.classList.remove('arc-popover-open');
  }

  function toggle() {
    if (pinned) close();
    else {
      open();
      pinned = true;
    }
  }

  function scheduleClose() {
    clearTimeout(pendingClose);
    pendingClose = setTimeout(() => {
      if (!pinned && !trigger.matches(':hover, :focus-visible') && !popover.matches(':hover, :focus-within')) close();
    }, 140);
  }

  for (const control of [trigger, popover]) {
    control.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse') open();
    });
    control.addEventListener('pointerleave', scheduleClose);
    control.addEventListener('focusin', open);
    control.addEventListener('focusout', scheduleClose);
  }

  return { close, reposition, toggle };
}
