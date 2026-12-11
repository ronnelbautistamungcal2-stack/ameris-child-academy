import { useCallback, useEffect, useState } from "react";

/**
 * useState that is remembered in the browser, so filters and searches are
 * still set after going to another page and coming back (client sheet 10-29
 * (15), rows 26 and 28).
 *
 * - key: a name unique to the page and the setting, e.g. "calendar:filters".
 * - storage: "session" (default; kept until the tab is closed) or "local"
 *   (kept across visits).
 *
 * The saved value is read after the first render, so the server render and
 * the first browser render match. Plain objects are merged over the initial
 * value, so a setting added later still gets its default.
 */
export default function useRememberedState(key, initial, { storage = "session" } = {}) {
  const [value, setValue] = useState(initial);
  const fullKey = `aca:remember:${key}`;

  useEffect(() => {
    try {
      const store = storage === "local" ? window.localStorage : window.sessionStorage;
      const raw = store.getItem(fullKey);
      if (raw !== null) {
        const saved = JSON.parse(raw);
        setValue((current) =>
          saved && typeof saved === "object" && !Array.isArray(saved) && current && typeof current === "object" && !Array.isArray(current)
            ? { ...current, ...saved }
            : saved,
        );
      }
    } catch {
      // Storage blocked or bad JSON: keep the initial value.
    }
  }, [fullKey, storage]);

  const set = useCallback(
    (next) => {
      setValue((current) => {
        const resolved = typeof next === "function" ? next(current) : next;
        try {
          const store = storage === "local" ? window.localStorage : window.sessionStorage;
          store.setItem(fullKey, JSON.stringify(resolved));
        } catch {
          // Ignore: the setting just won't be remembered.
        }
        return resolved;
      });
    },
    [fullKey, storage],
  );

  return [value, set];
}
