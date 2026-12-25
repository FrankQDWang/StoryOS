import { useCallback, useRef, useState } from "react";

/**
 * State whose newest value is in a ref from the change on, also before React commits it. `change` gives the next value
 * from the newest one. A step that ends the component reads the ref, so it loses no change of the same batch.
 */
export function useNewestState<T>(initial: T) {
  const [value, show] = useState(initial);
  const newest = useRef(value);
  const change = useCallback((next: (now: T) => T) => {
    newest.current = next(newest.current);
    show(newest.current);
  }, []);
  return [value, newest, change] as const;
}
