import { useEffect } from 'react';
import { api } from '../api';

/** Records which pane (backend IDE / frontend IDE / preview / shell) has focus, for replay analysis. */
export function useFocusTracking(active: boolean) {
  useEffect(() => {
    if (!active) return;
    let last = '';
    const check = () => {
      const el = document.activeElement as HTMLElement | null;
      const pane = !document.hasFocus() ? 'away' : el?.tagName === 'IFRAME' ? el.dataset.pane ?? 'iframe' : 'shell';
      if (pane !== last) {
        last = pane;
        api.events([{ t: Date.now(), src: 'shell', type: 'focus', pane }]).catch(() => {});
      }
    };
    check();
    const id = window.setInterval(check, 250);
    window.addEventListener('blur', check);
    window.addEventListener('focus', check);
    return () => {
      clearInterval(id);
      window.removeEventListener('blur', check);
      window.removeEventListener('focus', check);
    };
  }, [active]);
}
