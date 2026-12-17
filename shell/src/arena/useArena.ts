import { useEffect, useRef, useState } from 'react';
import { subscribeState } from '../api';
import type { ArenaState } from '../types';

export function useArenaState() {
  const [state, setState] = useState<ArenaState | null>(null);
  const offset = useRef(0);
  useEffect(() => subscribeState((s, o) => {
    offset.current = o;
    setState(s);
  }), []);
  return { state, now: () => Date.now() + offset.current };
}

/** Re-renders on every animation frame while `active`. */
export function useFrame(active: boolean): number {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const loop = () => {
      setTick((t) => t + 1);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active]);
  return 0;
}
