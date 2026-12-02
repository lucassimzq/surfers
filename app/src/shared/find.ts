/**
 * ⌘F: find words on the page in front of you. One engine for the app's own views (chats, threads, Markdown
 * artifacts) and for HTML artifact pages, which run in a locked frame: page-frame.ts puts this same function into the
 * page as text, so it must stay self-contained (no imports, nothing from outside its body).
 *
 * Matches are painted with the CSS Custom Highlight API, so the text itself is never touched: React keeps its nodes
 * and the chat doesn't change size or jump while you search.
 */

export interface FindState {
  /** How many matches (at most FIND_MAX). */
  n: number;
  /** Which one is current, from 0; -1 when there are none. */
  i: number;
  /** More matches than were counted. */
  more: boolean;
}

export interface Finder {
  /** Finds q. With jump, the current match is the first one in view or below it, scrolled to. */
  search(q: string, jump: boolean): FindState;
  /** Moves to the next (1) or previous (-1) match, wrapping around, and scrolls to it. */
  step(dir: number): FindState;
  /** Finds the same words again after the content changed, keeping your place and not scrolling. */
  refresh(): FindState;
  /** Removes the highlights. */
  clear(): void;
}

/** The highlight names: every match, and the current one. */
export const FIND_HIGHLIGHT = 'surfers-find';
export const FIND_HIGHLIGHT_NOW = 'surfers-find-now';
/** How matches look inside an artifact page (the app's own look is in styles.css). No single quotes: it goes into a script. */
export const FIND_LOOK =
  `::highlight(${FIND_HIGHLIGHT}) { background-color: rgba(255, 213, 61, .5); } ` +
  `::highlight(${FIND_HIGHLIGHT_NOW}) { background-color: #FF9F2E; color: #1D1D1B; }`;

export function makeFinder(root: Element, names: string[]): Finder {
  var MAX = 1000;
  var doc = root.ownerDocument;
  var win = doc.defaultView as Window & typeof globalThis;
  var HighlightCtor = (win as any).Highlight;
  var registry = win.CSS && (win.CSS as any).highlights;
  var SKIP = 'script,style,noscript,template,textarea,select,[data-find-skip]';
  var ranges: Range[] = [];
  var at = -1;
  var query = '';
  var more = false;

  function state(): FindState {
    return { n: ranges.length, i: at, more: more };
  }

  function collect(q: string) {
    var nodes: Text[] = [];
    var starts: number[] = [];
    var text = '';
    var ok = new Map<Element, boolean>();
    var usable = function (el: Element): boolean {
      var known = ok.get(el);
      if (known !== undefined) return known;
      // Hidden things (display: none, a closed menu) have no boxes; skipped parts stay skipped all the way down.
      var yes = !el.closest(SKIP) && el.getClientRects().length > 0 && win.getComputedStyle(el).visibility !== 'hidden';
      ok.set(el, yes);
      return yes;
    };
    var walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
    for (var node = walker.nextNode(); node; node = walker.nextNode()) {
      var value = node.nodeValue || '';
      var parent = node.parentElement;
      if (!value || !parent || !usable(parent)) continue;
      nodes.push(node as Text);
      starts.push(text.length);
      text += value;
    }
    var hay = text.toLowerCase();
    var needle = q.toLowerCase();
    // A few letters change length when lowered; then match the words as they are.
    if (hay.length !== text.length || needle.length !== q.length) {
      hay = text;
      needle = q;
    }
    var found: Range[] = [];
    var over = false;
    var nodeAt = function (offset: number, end: boolean): number {
      // The text node holding this offset; an end offset belongs to the node it ends in.
      var lo = 0;
      var hi = starts.length - 1;
      while (lo < hi) {
        var mid = (lo + hi + 1) >> 1;
        if (starts[mid] < offset || (!end && starts[mid] === offset)) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    if (needle) {
      for (var from = hay.indexOf(needle); from >= 0; from = hay.indexOf(needle, from + needle.length)) {
        if (found.length >= MAX) {
          over = true;
          break;
        }
        var a = nodeAt(from, false);
        var b = nodeAt(from + needle.length, true);
        var r = doc.createRange();
        r.setStart(nodes[a], from - starts[a]);
        r.setEnd(nodes[b], from + needle.length - starts[b]);
        found.push(r);
      }
    }
    ranges = found;
    more = over;
  }

  function paint() {
    if (registry && HighlightCtor) {
      registry.set(names[0], new HighlightCtor(...ranges));
      var now = at >= 0 ? new HighlightCtor(ranges[at]) : new HighlightCtor();
      now.priority = 1;
      registry.set(names[1], now);
    } else if (at >= 0) {
      // No highlight layer (older engines): select the current match instead.
      var sel = win.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(ranges[at]);
      }
    }
  }

  function scrollable(el: Element, axis: 'x' | 'y'): boolean {
    var big = axis === 'y' ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1;
    if (!big) return false;
    var o = win.getComputedStyle(el)[axis === 'y' ? 'overflowY' : 'overflowX'];
    return o === 'auto' || o === 'scroll' || o === 'overlay';
  }

  function reveal(r: Range) {
    var el = r.startContainer.parentElement;
    if (!el) return;
    // A chat that sticks to its end lets go first, so it doesn't snap back to the bottom.
    el.dispatchEvent(new CustomEvent('surfers-unpin', { bubbles: true }));
    for (var p: Element | null = el; p && p !== doc.documentElement && p !== doc.body; p = p.parentElement) {
      var rect = r.getBoundingClientRect();
      if (scrollable(p, 'y')) {
        var box = p.getBoundingClientRect();
        var edge = Math.min(60, box.height / 4);
        if (rect.top < box.top + edge || rect.bottom > box.bottom - edge) p.scrollTop += rect.top - (box.top + box.height / 2 - rect.height / 2);
      }
      rect = r.getBoundingClientRect();
      if (scrollable(p, 'x')) {
        var bx = p.getBoundingClientRect();
        if (rect.left < bx.left || rect.right > bx.right) p.scrollLeft += rect.left - (bx.left + bx.width / 2 - rect.width / 2);
      }
    }
    var end = r.getBoundingClientRect();
    if (end.top < 0 || end.bottom > win.innerHeight) win.scrollBy(0, end.top - win.innerHeight / 2 + end.height / 2);
    if (end.left < 0 || end.right > win.innerWidth) win.scrollBy(end.left - win.innerWidth / 2, 0);
  }

  /** The first match in view or below it; when everything is above, the last one (the nearest above). */
  function firstInView(): number {
    var top = 0;
    for (var p: Element | null = root; p; p = p.parentElement) {
      if (scrollable(p, 'y')) {
        top = p.getBoundingClientRect().top;
        break;
      }
    }
    for (var k = 0; k < ranges.length; k++) {
      var rects = ranges[k].getClientRects();
      if (rects.length && rects[0].bottom > top) return k;
    }
    return ranges.length - 1;
  }

  return {
    search: function (q: string, jump: boolean) {
      query = q;
      collect(q);
      at = ranges.length ? (jump ? firstInView() : 0) : -1;
      paint();
      if (jump && at >= 0) reveal(ranges[at]);
      return state();
    },
    step: function (dir: number) {
      if (!ranges.length) return state();
      at = (at + (dir < 0 ? -1 : 1) + ranges.length) % ranges.length;
      paint();
      reveal(ranges[at]);
      return state();
    },
    refresh: function () {
      var old = at >= 0 ? ranges[at] : null;
      collect(query);
      at = -1;
      if (ranges.length) {
        // Keep the same match current when it's still there (new text usually lands below it).
        if (old) {
          for (var k = 0; k < ranges.length; k++) {
            if (ranges[k].compareBoundaryPoints(0 /* START_TO_START */, old) >= 0) {
              at = k;
              break;
            }
          }
        }
        if (at < 0) at = 0;
      }
      paint();
      return state();
    },
    clear: function () {
      ranges = [];
      at = -1;
      query = '';
      more = false;
      if (registry) {
        registry.delete(names[0]);
        registry.delete(names[1]);
      }
    },
  };
}
