import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { D, EASE, Glide, reduced } from './motion';

/**
 * The sidebar's list of bots and groups, latest worked on top (latestFirst in shared/order.ts). Nothing to drag: when
 * the order changes, rows slide from where they were to their new place (FLIP, transforms only, --d3 / --e-io).
 * With reduced motion the rows that moved only fade in, quickly. A row that arrives after the list was first drawn
 * (just pinned or unpinned, so it came from the other list, or just made) fades in, so the eye finds where it went.
 */
export function LatestList<T extends { id: string }>({ items, row }: { items: T[]; row: (item: T) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const tops = useRef(new Map<string, number>());
  const key = items.map((x) => x.id).join(' ');
  const lastKey = useRef(key);

  useLayoutEffect(() => {
    const list = box.current?.querySelector<HTMLElement>(':scope > .plist');
    if (!list) return;
    const els = [...list.querySelectorAll<HTMLElement>(':scope > [data-side-id]')];
    if (lastKey.current !== key) {
      const calm = reduced();
      for (const el of els) {
        const was = tops.current.get(el.dataset.sideId!);
        if (was === undefined) {
          if (tops.current.size) el.animate(calm ? [{ opacity: 0.3 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: calm ? 100 : D.d3, easing: calm ? 'linear' : EASE.out });
          continue;
        }
        const dy = was - el.offsetTop;
        if (Math.abs(dy) < 1) continue;
        if (calm) el.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 100, easing: 'linear' });
        else el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: D.d3, easing: EASE.io });
      }
      lastKey.current = key;
    }
    tops.current = new Map(els.map((el) => [el.dataset.sideId!, el.offsetTop]));
  });

  return (
    <div ref={box} className="side-list">
      <Glide items=".prow, .srow" className="plist">
        {items.map((x) => (
          <div key={x.id} className="side-item" data-side-id={x.id}>
            {row(x)}
          </div>
        ))}
      </Glide>
    </div>
  );
}
