/** Where the artifact window sits in its chat, kept apart so it can be tested without the page. */

/** Where the window sits, kept on this Mac: offset from the chat's right and top edges, and its size. */
export interface Place {
  right: number;
  top: number;
  w: number;
  h: number;
}
export const MIN_W = 320;
export const MIN_H = 260;
export const EDGE = 8;

export const MIN_SPLIT_W = 320;
export const MIN_CHAT_W = 340;

/** Width of the split artifact panel, kept inside the available workspace (window minus sidebar). */
export function fitSplitWidth(w: number, workspaceW: number): number {
  if (workspaceW <= 0) return Math.max(MIN_SPLIT_W, w);
  const maxW = Math.max(240, workspaceW - MIN_CHAT_W);
  const minW = Math.min(MIN_SPLIT_W, maxW);
  return Math.round(Math.max(minW, Math.min(w, maxW)));
}

/** The place kept inside a chat of this size: at least MIN_W by MIN_H, never past an edge. */
export function fitPlace(p: Place, W: number, H: number): Place {
  const w = Math.max(Math.min(MIN_W, W - 2 * EDGE), Math.min(p.w, W - 2 * EDGE));
  const h = Math.max(Math.min(MIN_H, H - 2 * EDGE), Math.min(p.h, H - 2 * EDGE));
  return { w, h, right: Math.min(Math.max(EDGE, p.right), W - w - EDGE), top: Math.min(Math.max(EDGE, p.top), H - h - EDGE) };
}

/** A side or corner the window is resized from: n, s, e, w and the four corners. */
export type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export const EDGES: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));

/** The place after dragging one edge or corner by dx, dy: the opposite sides stay put, and it never gets
 * smaller than MIN_W by MIN_H or goes past the chat's edges. */
export function resizePlace(s: Place, edge: Edge, dx: number, dy: number, W: number, H: number): Place {
  let { right, top, w, h } = s;
  if (edge.includes('e')) {
    w = clamp(s.w + dx, MIN_W, s.right + s.w - EDGE);
    right = s.right + s.w - w;
  } else if (edge.includes('w')) {
    w = clamp(s.w - dx, MIN_W, W - EDGE - s.right);
  }
  if (edge.includes('s')) {
    h = clamp(s.h + dy, MIN_H, H - EDGE - s.top);
  } else if (edge.includes('n')) {
    h = clamp(s.h - dy, MIN_H, s.top + s.h - EDGE);
    top = s.top + s.h - h;
  }
  return fitPlace({ right, top, w, h }, W, H);
}
