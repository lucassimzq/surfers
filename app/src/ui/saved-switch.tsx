import { useEffect, useState } from 'react';

/**
 * A switch for a setting kept on the server: it moves the moment you press it, and goes back if the save failed
 * (ctx.run has said why). Your press shows until the app's state has the same answer.
 */
export function SavedSwitch({ on, label, onSet }: { on: boolean; label: string; onSet: (v: boolean) => Promise<boolean> }) {
  const [want, setWant] = useState<boolean | null>(null);
  useEffect(() => {
    if (want === on) setWant(null);
  }, [on, want]);
  return (
    <input
      type="checkbox"
      className="cm-switch"
      aria-label={label}
      checked={want ?? on}
      onChange={(e) => {
        const v = e.target.checked;
        setWant(v);
        void onSet(v).then((ok) => !ok && setWant(null));
      }}
    />
  );
}
