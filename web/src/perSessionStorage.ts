import { useSyncExternalStore } from "react";

/** Something kept on this Device for each Session, in the browser's storage. */
export interface PerSession<T> {
  get(sessionId: string): T | undefined;
  /** Keeps `value` for the Session, or forgets it when undefined. */
  set(sessionId: string, value: T | undefined): void;
  /** The Session's value, followed as it changes, in another tab too. */
  use(sessionId: string | undefined): T | undefined;
  /** Forgets what is kept for every Session not in `existing`. */
  forgetMissing(existing: ReadonlySet<string>): void;
}

/**
 * What the browser keeps under `name` for each Session, dropping what isn't a `T`. Each
 * Session has a key of its own, so tabs open at once never write over each other's Sessions.
 */
export function perSession<T>(
  name: string,
  isValid: (value: unknown) => value is T,
): PerSession<T> {
  const prefix = `${name}.`;
  const kept = new Map<string, T>();
  const listeners = new Set<() => void>();

  /** Takes in what the storage holds under `key`, if it is one of these. */
  const take = (key: string, json: string | null) => {
    if (!key.startsWith(prefix)) return;
    const sessionId = key.slice(prefix.length);
    kept.delete(sessionId);
    try {
      const value: unknown = JSON.parse(json ?? "null");
      if (isValid(value)) kept.set(sessionId, value);
    } catch {
      // Garbled: as if nothing were kept.
    }
  };
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };

  try {
    for (const key of Object.keys(localStorage)) take(key, localStorage.getItem(key));
  } catch {
    // Storage unavailable: nothing is kept from before.
  }
  // Another tab's change. A null key is the whole storage cleared.
  window.addEventListener("storage", ({ key, newValue }) => {
    if (key === null) kept.clear();
    else take(key, newValue);
    tell();
  });

  const set = (sessionId: string, value: T | undefined) => {
    if (kept.get(sessionId) === value) return;
    if (value === undefined) kept.delete(sessionId);
    else kept.set(sessionId, value);
    try {
      if (value === undefined) localStorage.removeItem(prefix + sessionId);
      else localStorage.setItem(prefix + sessionId, JSON.stringify(value));
    } catch {
      // Storage unavailable: it lasts until the page is closed.
    }
    tell();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return {
    get: (sessionId) => kept.get(sessionId),
    set,
    use: (sessionId) =>
      useSyncExternalStore(subscribe, () =>
        sessionId === undefined ? undefined : kept.get(sessionId),
      ),
    forgetMissing: (existing) => {
      for (const id of [...kept.keys()]) if (!existing.has(id)) set(id, undefined);
    },
  };
}
