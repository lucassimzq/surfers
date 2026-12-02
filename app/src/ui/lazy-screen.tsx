// Screens most launches never open (Settings, Memory, the inspector) live in their own script files (M16), so the
// first screen loads and compiles less. Each is fetched in the background shortly after the first paint, so when you
// open it it's already there and shows at once: no blank frame, no jump. Only if you open it before then does it
// wait for its file (from this Mac's own server: a few milliseconds).
// If its file fails to load (refused, or gone after an update), the screen shows a small message with Try again in
// its place and the window stays as it is; the next open asks for the file again.
import { Component, useEffect, useState, type ComponentType, type JSX, type ReactNode } from 'react';
import { useEscape } from './escape';

const all: (() => Promise<unknown>)[] = [];

/** "Couldn't open this" with Try again, where the screen would be. */
function Failed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="screen-failed" role="alert">
      Couldn't open this.
      <button type="button" className="btn quiet" onClick={onRetry}>Try again</button>
    </div>
  );
}

/** A screen that throws while it draws shows the same message instead of taking the window down. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <Failed onRetry={() => this.setState({ failed: false })} /> : this.props.children;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyScreen<C extends ComponentType<any>>(load: () => Promise<C>): C {
  type P = JSX.LibraryManagedAttributes<C, React.ComponentProps<C>>;
  let Loaded: ComponentType<P> | null = null;
  let loading: Promise<ComponentType<P>> | null = null;
  const preload = () =>
    (loading ??= load().then(
      (c) => (Loaded = c as ComponentType<P>),
      (e) => {
        loading = null; // never keep a failure: the next open asks again
        throw e;
      },
    ));
  all.push(preload);
  function Screen(props: P) {
    const [, loaded] = useState(0);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (Loaded || failed) return;
      let on = true;
      preload().then(
        () => on && loaded((n) => n + 1),
        () => on && setFailed(true),
      );
      return () => void (on = false);
    }, [failed]);
    // Escape while its file is still on the way (or failed) closes it, as it would close the screen itself.
    const close = (props as { onClose?: () => void }).onClose;
    useEscape(!Loaded && !!close, () => close?.());
    if (Loaded) return <Guard><Loaded {...props} /></Guard>;
    return failed ? <Failed onRetry={() => setFailed(false)} /> : null;
  }
  return Screen as unknown as C;
}

/** Fetches every lazy screen once the window is idle after its first paint. */
export function preloadScreens(): void {
  const go = () => all.forEach((p) => p().catch(() => {}));
  const idle = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  if (idle) idle(go, { timeout: 2000 });
  else window.setTimeout(go, 600);
}
