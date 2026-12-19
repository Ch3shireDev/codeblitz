import { useEffect, useState } from 'react';
import { api } from './api';
import type { StackInfo } from './types';

/** Stack definitions from the conductor; empty in the replay viewer (labels then fall back to known names). */
export function useStacks(): StackInfo[] {
  const [stacks, setStacks] = useState<StackInfo[]>([]);
  useEffect(() => {
    api.stacks().then(setStacks).catch(() => {});
  }, []);
  return stacks;
}
