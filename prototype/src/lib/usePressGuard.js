// Trailing guard for rapid repeat presses (double taps, duplicate click events).
// Not a debounce: the first action runs immediately, repeats inside the window
// are ignored. Keeps its own timer state per hook instance.
import { useCallback, useRef } from 'react';

export function usePressGuard(windowMs = 150) {
  const lastAtRef = useRef(0);

  return useCallback(
    (action) => {
      const now = Date.now();
      if (now - lastAtRef.current < windowMs) return false;
      lastAtRef.current = now;
      if (typeof action === 'function') action();
      return true;
    },
    [windowMs],
  );
}
