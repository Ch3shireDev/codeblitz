import type { ArenaState } from '../types';

/**
 * A red build makes every check of the side that depends on it fail with a misleading message
 * ("Brak pola [data-testid=…]" while the field is there, only the code does not compile). This names the
 * real cause instead. API checks depend on the backend; UI checks on the frontend first, then on the
 * backend (they create their data through the API).
 */
export function buildBlock(state: ArenaState, kind: 'api' | 'ui' | undefined): string | null {
  const { build } = state.env;
  if (kind === 'ui' && build.frontend === 'error') return 'błąd kompilacji frontendu';
  if (kind && build.backend === 'error') return 'błąd kompilacji backendu';
  return null;
}
