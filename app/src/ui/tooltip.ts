/**
 * Top-level portal tooltip for every [data-tip] element in the app.
 *
 * Rendering one fixed bubble directly on document.body (above every modal, lightbox, scroll mask and overflow: hidden
 * panel) means tooltips are never clipped by panel edges or buried under another stacking context, and always clamp
 * inside the viewport.
 */

/** A Mac waits about a second before the first one. With one just shown, the next comes at once as you move along. */
const DELAY_MS = 1000;
const NEXT_MS = 60;
const STILL_READING_MS = 400;
const GAP = 6;
const PAD = 8;
/** Extra room for a tip on the left, so it clears the edge of the menu its button is in. */
const TIP_CLEAR = 10;

/** Elements whose tooltip prefers to open above rather than below (bottom docks, chat feeds, sidebar footer/rows). */
const PREFER_TOP = '.composer, .chatcol, .side-foot, .jump-down';

/**
 * data-tip-cut: the tip only shows while the text in the element's [data-cut] part is cut off (a long job title in the
 * sidebar), so a title that fits never gets a bubble repeating it. data-tip-more is what else there is to say, and
 * shows either way.
 */
function tipText(el: Element): string {
  if (el.getAttribute('data-menu') === 'open') return '';
  if (el.hasAttribute('data-tip-cut')) {
    const part = el.querySelector('[data-cut]') || el;
    const more = el.getAttribute('data-tip-more') || '';
    if (part.scrollWidth <= part.clientWidth) return more;
    if (more) return `${el.getAttribute('data-tip')} · ${more}`;
  }
  return el.getAttribute('data-tip') || '';
}

function visibleAnchor(el: Element): DOMRect | null {
  if (!el.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return null;
  const st = getComputedStyle(el);
  if (st.visibility === 'hidden' || st.display === 'none') return null;
  return r;
}

/** Places the bubble above or below `el`, flipping if it would leave the viewport and clamping horizontally.
 * data-tip-pos="right" or "left" puts it beside `el` instead (stacked buttons, where a bubble below would cover the next one). */
function place(bubble: HTMLDivElement, el: Element): boolean {
  const r = visibleAnchor(el);
  if (!r) return false;
  const w = bubble.offsetWidth;
  const h = bubble.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (el.getAttribute('data-tip-pos') === 'right' && r.right + GAP + w <= vw - PAD) {
    const y = Math.max(PAD, Math.min(r.top + r.height / 2 - h / 2, vh - h - PAD));
    bubble.style.transform = `translate3d(${Math.round(r.right + GAP)}px, ${Math.round(y)}px, 0)`;
    return true;
  }
  if (el.getAttribute('data-tip-pos') === 'left' && r.left - GAP - TIP_CLEAR - w >= PAD) {
    const y = Math.max(PAD, Math.min(r.top + r.height / 2 - h / 2, vh - h - PAD));
    bubble.style.transform = `translate3d(${Math.round(r.left - GAP - TIP_CLEAR - w)}px, ${Math.round(y)}px, 0)`;
    return true;
  }
  const preferTop = el.getAttribute('data-tip-pos') === 'top' || !!el.closest(PREFER_TOP);
  const fitsBelow = r.bottom + GAP + h <= vh - PAD;
  const fitsAbove = r.top - GAP - h >= PAD;
  const above = preferTop ? (fitsAbove || !fitsBelow) : (!fitsBelow && fitsAbove);
  let y = above ? r.top - GAP - h : r.bottom + GAP;
  y = Math.max(PAD, Math.min(y, vh - h - PAD));
  const rawX = el.classList.contains('pend-item') ? r.left : r.left + r.width / 2 - w / 2;
  const x = Math.max(PAD, Math.min(rawX, vw - w - PAD));
  bubble.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  return true;
}

/** Starts watching [data-tip] hovers and focus-visible across the document. Returns a cleanup function. */
export function watchTooltips(): () => void {
  const bubble = document.createElement('div');
  bubble.className = 'tip-bubble';
  bubble.setAttribute('data-tip-bubble', '');
  bubble.setAttribute('role', 'tooltip');
  bubble.setAttribute('aria-hidden', 'true');
  document.body.appendChild(bubble);

  let active: Element | null = null;
  let shown = false;
  let shownAt = -Infinity;
  let timer: number | undefined;
  let liveness: number | undefined;
  let obs: MutationObserver | null = null;

  const stopTrack = () => {
    if (liveness !== undefined) clearInterval(liveness);
    liveness = undefined;
  };

  const stopObs = () => {
    obs?.disconnect();
    obs = null;
  };

  const hide = (clearActive = true) => {
    clearTimeout(timer);
    timer = undefined;
    stopTrack();
    if (shown) shownAt = performance.now();
    shown = false;
    bubble.classList.remove('on');
    bubble.setAttribute('aria-hidden', 'true');
    if (clearActive) {
      stopObs();
      active = null;
    }
  };

  // Lightweight disconnect/visibility check while shown (replaces a 60–120 Hz rAF loop).
  const startTrack = () => {
    stopTrack();
    liveness = window.setInterval(() => {
      if (!shown || !active) return stopTrack();
      if (!active.isConnected) return hide();
      const text = tipText(active);
      if (!text) return hide();
      if (bubble.textContent !== text) {
        bubble.textContent = text;
        if (!place(bubble, active)) return hide();
      }
    }, 250);
  };

  const showNow = (el: Element, instant = false) => {
    const text = tipText(el);
    if (!text) return hide(false);
    bubble.textContent = text;
    if (instant) bubble.style.transition = 'none';
    if (!place(bubble, el)) return hide();
    shown = true;
    bubble.classList.add('on');
    bubble.setAttribute('aria-hidden', 'false');
    if (instant) {
      void bubble.offsetWidth;
      bubble.style.transition = '';
    }
    startTrack();
  };

  const watchAnchor = (el: Element) => {
    stopObs();
    obs = new MutationObserver(() => {
      if (active !== el) return;
      const text = tipText(el);
      if (!text) return hide(false);
      // Live text changes (e.g. "Copy" → "Copied") appear right away while the pointer stays on the button.
      if (shown || el.matches(':hover')) showNow(el);
    });
    obs.observe(el, { attributes: true, attributeFilter: ['data-tip', 'data-menu'] });
  };

  const enter = (el: Element) => {
    if (el === active && (shown || timer !== undefined)) return;
    hide();
    const text = tipText(el);
    if (!text) return;
    active = el;
    watchAnchor(el);
    timer = window.setTimeout(() => {
      timer = undefined;
      if (active === el) showNow(el);
    }, performance.now() - shownAt < STILL_READING_MS ? NEXT_MS : DELAY_MS);
  };

  const onOver = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    const target = e.target instanceof Element ? e.target.closest('[data-tip]') : null;
    if (!target) {
      if (active) hide();
      return;
    }
    enter(target);
  };

  const onOut = (e: PointerEvent) => {
    if (!active) return;
    const next = e.relatedTarget instanceof Element ? e.relatedTarget.closest('[data-tip]') : null;
    if (next === active) return;
    if (next) enter(next);
    else hide();
  };

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target instanceof Element ? e.target.closest('[data-tip]') : null;
    if (target && target.matches(':focus-visible')) enter(target);
  };

  const onFocusOut = () => {
    if (active && !active.matches(':hover')) hide();
  };

  const onDown = () => {
    // Hide on click (keep watching active so Copy → Copied can update immediately while hovered). A press ends the
    // reading too: the next tip takes its time again.
    if (active) hide(false);
    shownAt = -Infinity;
  };

  const onScroll = () => {
    if (active || shown) hide();
  };

  const onKey = () => {
    if (active || shown) hide();
  };

  const onBlur = () => hide();

  // Synchronous probe hook for e2e tests (tooltips-e2e.mjs): pass an element in detail to show immediately, or null to hide.
  const onProbe = (e: Event) => {
    const el = (e as CustomEvent<Element | null>).detail;
    if (!el) return hide();
    active = el;
    showNow(el, true);
  };

  document.addEventListener('pointerover', onOver);
  document.addEventListener('pointerout', onOut);
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onScroll, { passive: true });
  window.addEventListener('blur', onBlur);
  window.addEventListener('surfers-tip-probe', onProbe);

  return () => {
    hide();
    document.removeEventListener('pointerover', onOver);
    document.removeEventListener('pointerout', onOut);
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('focusout', onFocusOut);
    document.removeEventListener('scroll', onScroll, { capture: true });
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onScroll);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('surfers-tip-probe', onProbe);
    bubble.remove();
  };
}
