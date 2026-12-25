/**
 * HTML pages (artifacts, and .html files a task wrote) run in a locked-down frame in the viewer, served from an address
 * of their own (server/frame-server.ts). The iPhone app puts the same policies and script into its web view
 * (PageFrame in ios/Sources/UI/ArtifactViews.swift).
 */
import { FIND_HIGHLIGHT, FIND_HIGHLIGHT_NOW, FIND_LOOK, makeFinder } from './find.js';

/**
 * What goes at the top of a page before it runs in the frame. The frame is sandboxed without
 * allow-same-origin, so the page gets an origin of its own: it can't read the app, its token or its storage.
 * The policy lets it load scripts, styles, fonts and pictures from https (CDNs), and nothing from this computer.
 * Links can't navigate the frame: web links go to the app, which opens them in your browser, and #links scroll.
 */
export const PAGE_POLICY =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: blob: data:; style-src 'unsafe-inline' https: data:; " +
  "img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; connect-src https:; worker-src blob:; " +
  "frame-src 'none'; form-action 'none'; base-uri 'none'";
/** Where a page with live data may get its scripts, styles and fonts: the big public libraries, and Google Fonts. */
const LIBRARIES = 'https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://esm.sh https://cdn.tailwindcss.com';
/** The same places in words, for the agents that write these pages. */
export const LIBRARY_NAMES = "jsDelivr, unpkg, cdnjs, esm.sh, Tailwind's CDN and Google Fonts";
/**
 * The same for a page that reads its crew's live data (readsLiveData). It gets libraries and fonts from the places
 * above and nothing else from the web: no requests, no pictures from other sites. What it reads stays in the page.
 */
export const LIVE_PAGE_POLICY =
  `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data: ${LIBRARIES}; style-src 'unsafe-inline' data: ${LIBRARIES} https://fonts.googleapis.com; ` +
  `img-src data: blob:; font-src data: ${LIBRARIES} https://fonts.gstatic.com; media-src data: blob:; connect-src 'none'; worker-src blob:; ` +
  "frame-src 'none'; form-action 'none'; base-uri 'none'";
/**
 * Whether a page gets its crew's live data: it names surfers.data, or takes window.surfers for anything but sending a
 * message or its status. The viewers hand data only to these pages, so a page has the data or the open web, never both.
 */
export function readsLiveData(html: string): boolean {
  return (
    /\bsurfers\s*(?:\?\.|\.)\s*data\b|\bsurfers\s*\[/.test(html) ||
    /\b(?:window|self|globalThis)\s*(?:\?\.|\.|\[\s*['"`])\s*surfers\b(?!\s*(?:\?\.|\.)\s*(?:prompt|status|onStatus)\b)/.test(html)
  );
}
/** Sites a page with live data asks for and won't get, so whoever wrote it can put what it needs in the page instead. */
export function outOfReach(html: string): string[] {
  if (!readsLiveData(html)) return [];
  const asks = /(?:\bsrc\s*=\s*["']?|\burl\(\s*["']?|\bfetch\(\s*["'`]|\bimport\s*\(?\s*["']|\bfrom\s*["']|<link\b[^>]*?\bhref\s*=\s*["']?)(https?:\/\/[^\s"'`)<>/?#]+)/gi;
  const open = [...LIBRARIES.split(' '), 'https://fonts.googleapis.com', 'https://fonts.gstatic.com'];
  return [...new Set([...html.matchAll(asks)].map((m) => m[1].toLowerCase()))].filter((o) => !open.includes(o)).map((o) => o.replace(/^https?:\/\//, ''));
}
/** Calls that reach other computers without the policy having a say. A page with live data goes without them. */
const NO_CALLS = "['RTCPeerConnection','webkitRTCPeerConnection'].forEach(function (k) { try { Object.defineProperty(window, k, { value: undefined }); } catch (_) {} });";
/**
 * window.__aoWhat(x, y): a few words on what is at that point of the page, for a note you pin on an artifact:
 * 'the "Continue" button', 'the heading "Welcome"', 'the text "Three cards…"', or '' when there's nothing to name.
 * The iPhone app puts the same function into its web view (PageFrame.what in ArtifactViews.swift).
 */
export const WHAT_SCRIPT = `window.__aoWhat = function (x, y) {
    var el = document.elementFromPoint(x, y);
    if (!el || el === document.body || el === document.documentElement) return '';
    var named = el.closest('button,a,input,select,textarea,label,img,svg,h1,h2,h3,h4,h5,h6,li,td,th,[role=button],[aria-label]') || el;
    var kinds = { BUTTON: 'button', A: 'link', INPUT: 'field', SELECT: 'menu', TEXTAREA: 'text box', LABEL: 'label', IMG: 'picture', svg: 'picture', H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading', LI: 'list item', TD: 'table cell', TH: 'table heading' };
    var kind = kinds[named.tagName] || (named.getAttribute('role') === 'button' ? 'button' : '');
    var text = (named.getAttribute('aria-label') || named.getAttribute('alt') || named.innerText || named.getAttribute('placeholder') || named.getAttribute('title') || '').replace(/\\s+/g, ' ').trim();
    if (text.length > 60) text = text.slice(0, 57).trim() + '…';
    if (kind === 'button' || kind === 'link' || kind === 'field' || kind === 'menu' || kind === 'text box' || kind === 'picture') return 'the ' + (text ? '"' + text + '" ' : '') + kind;
    if (kind) return text ? 'the ' + kind + ' "' + text + '"' : 'a ' + kind;
    // Plain text only counts when the point is on its words, not on the blank part of a box around them.
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue;
      var r = document.createRange(); r.selectNodeContents(n);
      var rs = r.getClientRects();
      for (var i = 0; i < rs.length; i++) if (x >= rs[i].left - 2 && x <= rs[i].right + 2 && y >= rs[i].top - 2 && y <= rs[i].bottom + 2) return text ? 'the text "' + text + '"' : '';
    }
    return '';
  };`;
const PAGE_SCRIPT = `(function(){
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || e.defaultPrevented) return;
    var href = a.getAttribute('href') || '';
    if (href.charAt(0) === '#') {
      e.preventDefault();
      var id = decodeURIComponent(href.slice(1));
      var el = id ? document.getElementById(id) || document.getElementsByName(id)[0] : null;
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); else if (!id) window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    e.preventDefault();
    if (/^(https?:|mailto:)/i.test(href)) parent.postMessage({ aoPage: 'link', url: href }, '*');
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !e.defaultPrevented) parent.postMessage({ aoPage: 'close' }, '*');
  });
  // ⌘F and ⌘G pressed inside the page open the app's find bar on it.
  var finder = null;
  window.addEventListener('keydown', function (e) {
    var k = (e.key || '').toLowerCase();
    // The shortcut key: Command on a Mac, Ctrl on Windows.
    var mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
    var mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod || e.altKey || (k !== 'f' && k !== 'g')) return;
    e.preventDefault();
    e.stopPropagation();
    parent.postMessage({ aoPage: 'findKey', key: k, shift: e.shiftKey }, '*');
  }, true);
  ${WHAT_SCRIPT}
  var lastY = -1;
  function report() {
    var y = Math.round(window.scrollY || 0);
    if (y !== lastY) { lastY = y; parent.postMessage({ aoPage: 'scroll', y: y }, '*'); }
  }
  window.addEventListener('scroll', function () { requestAnimationFrame(report); }, { passive: true });
  // Note pins stay on the element they were dropped on: when the page reflows (the viewer resized), say where each is now.
  var pinAt = {};
  var pinTimer = 0;
  function pinSpots() {
    var out = {}, any = false, sy = window.scrollY || 0, w = window.innerWidth || 1;
    for (var k in pinAt) {
      var p = pinAt[k];
      if (!p.el.isConnected) continue;
      var r = p.el.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      out[k] = { x: (r.left + Math.min(p.dx, r.width)) / w, y: Math.round(r.top + sy + Math.min(p.dy, r.height)) };
      any = true;
    }
    if (any) parent.postMessage({ aoPage: 'pins', at: out }, '*');
  }
  function pinsLater() { clearTimeout(pinTimer); pinTimer = setTimeout(pinSpots, 60); }
  window.addEventListener('resize', pinsLater);
  if (window.ResizeObserver) new ResizeObserver(pinsLater).observe(document.documentElement);
  function pathOf(el) {
    var parts = [];
    for (; el && el.nodeType === 1 && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      var i = 1;
      for (var s = el.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === el.tagName) i++;
      parts.unshift(el.tagName.toLowerCase() + ':nth-of-type(' + i + ')');
    }
    return parts.length ? 'body > ' + parts.join(' > ') : '';
  }
  // Kept as an offset from the element's top left, so a pin by a control in a wide row stays by the control.
  function pinOn(n, x, y) {
    var el = document.elementFromPoint(x, y);
    if (!el || el === document.body || el === document.documentElement) return null;
    var r = el.getBoundingClientRect();
    pinAt[n] = { el: el, dx: x - r.left, dy: y - r.top };
    return { path: pathOf(el), dx: pinAt[n].dx, dy: pinAt[n].dy };
  }
  var reqSeq = 0;
  var pending = {};
  var dataSubs = [];
  var statusSubs = [];
  var statusState = { online: true, cached: false, queued: 0 };
  function req(method, params) {
    return new Promise(function (resolve, reject) {
      var id = ++reqSeq;
      pending[id] = { resolve: resolve, reject: reject };
      parent.postMessage({ surfersBridge: 'req', id: id, method: method, params: params || {} }, '*');
    });
  }
  function onSub(list, fn) {
    if (typeof fn !== 'function') return function () {};
    list.push(fn);
    return function () {
      var idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    };
  }
  window.surfers = {
    data: {
      get: function (collection) { return req('data.get', collection ? { collection: String(collection) } : {}); },
      upsert: function (collection, items, summary) {
        return req('data.mutate', { collection: collection, op: 'upsert', items: Array.isArray(items) ? items : [items], summary: summary });
      },
      patch: function (collection, idOrPatch, patch, summary) {
        var byId = typeof idOrPatch === 'string';
        return req('data.mutate', byId ? { collection: collection, op: 'patch', id: idOrPatch, patch: patch, summary: summary } : { collection: collection, op: 'patch', patch: idOrPatch, summary: patch });
      },
      delete: function (collection, id, summary) {
        return req('data.mutate', { collection: collection, op: 'delete', id: id, summary: summary });
      },
      set: function (collection, value, summary) {
        return req('data.mutate', { collection: collection, op: 'set', value: value, summary: summary });
      },
      remove: function (collection, summary) {
        return req('data.mutate', { collection: collection, op: 'remove', summary: summary });
      },
      // Results were replaced by Apps; older pages that still ask get an empty list.
      results: function () { return Promise.resolve([]); },
      onChange: function (fn) { return onSub(dataSubs, fn); }
    },
    prompt: function (text) { return req('prompt', { text: String(text || '') }); },
    get status() { return Object.assign({}, statusState); },
    onStatus: function (fn) { return onSub(statusSubs, fn); }
  };
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== parent || !d || typeof d !== 'object') return;
    if (d.surfersBridge === 'res' && pending[d.id]) {
      var h = pending[d.id];
      delete pending[d.id];
      if (d.ok) h.resolve(d.data); else h.reject(new Error(d.error || 'Request failed'));
      return;
    }
    if (d.surfersBridge === 'event') {
      if (d.name === 'data') {
        dataSubs.slice().forEach(function (fn) { try { fn(d.data); } catch (_) {} });
      } else if (d.name === 'status' && d.data && typeof d.data === 'object') {
        statusState = Object.assign({}, statusState, d.data);
        statusSubs.slice().forEach(function (fn) { try { fn(Object.assign({}, statusState)); } catch (_) {} });
      }
      return;
    }
    if (d.aoPage === 'what') {
      var anchor = typeof d.n === 'number' ? pinOn(d.n, d.x, d.y) : null;
      parent.postMessage({ aoPage: 'what', id: d.id, what: window.__aoWhat(d.x, d.y), anchor: anchor }, '*');
    } else if (d.aoPage === 'anchors' && d.pins && d.pins.length) {
      // The viewer moved (and so reloaded) this page: find each pin's element again and say where it is now.
      d.pins.forEach(function (p) {
        var el = null;
        try { el = p.path ? document.querySelector(p.path) : null; } catch (_) {}
        if (el) pinAt[p.n] = { el: el, dx: p.dx, dy: p.dy };
      });
      pinsLater();
    }
    else if (d.aoPage === 'find') {
      // ⌘F in the app, aimed at this page: find here and say how many.
      if (!finder) {
        finder = (${makeFinder.toString()})(document.body || document.documentElement, ['${FIND_HIGHLIGHT}', '${FIND_HIGHLIGHT_NOW}']);
        var look = document.createElement('style');
        look.textContent = '${FIND_LOOK}';
        (document.head || document.documentElement).appendChild(look);
      }
      var s = d.op === 'search' ? finder.search(String(d.q || ''), true) : d.op === 'step' ? finder.step(d.dir) : (finder.clear(), null);
      if (s) parent.postMessage({ aoPage: 'found', n: s.n, i: s.i, more: s.more }, '*');
    }
    else if (d.aoPage === 'wheel') {
      var el = document.elementFromPoint(d.x, d.y);
      while (el && el !== document.body && el !== document.documentElement && !(el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
      (el && el !== document.body && el !== document.documentElement ? el : window).scrollBy(d.dx || 0, d.dy || 0);
    }
  });
})();`;

/**
 * The page with the policy and the link script as the very first thing in it, so nothing of the page's own can run
 * before them. Only a doctype the page opens with stays in front (that keeps it in standards mode). The place is
 * never found by looking for <head> or <html>: a page can write those inside a comment, or after a script of its own,
 * and that script would run with no policy. The browser puts what comes first into the head by itself.
 */
export function framedPage(html: string): string {
  const live = readsLiveData(html);
  const head = `<meta http-equiv="Content-Security-Policy" content="${live ? LIVE_PAGE_POLICY : PAGE_POLICY}"><script>${live ? NO_CALLS : ''}${PAGE_SCRIPT}</script>`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0];
  if (doctype) return doctype + head + html.slice(doctype.length);
  // No doctype. A whole page (it opens with <html> or <head>) is left without one, as it was written; a fragment gets one.
  if (/^\s*<(html|head)[\s>]/i.test(html)) return head + html;
  return '<!doctype html><meta charset="utf-8">' + head + html;
}
