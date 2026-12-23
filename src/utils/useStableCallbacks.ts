import { useInsertionEffect, useMemo, useRef } from 'react';

type CallbackMap = Record<string, ((...args: never[]) => unknown) | undefined>;

/**
 * Builds wrappers that keep their identity and always call the latest version from `getLatest`.
 */
export function createStableCallbacks<T extends CallbackMap>(
  names: readonly string[],
  getLatest: () => T
): T {
  return Object.fromEntries(
    names.map((name) => [
      name,
      (...args: unknown[]) =>
        (getLatest()[name] as ((...a: unknown[]) => unknown) | undefined)?.(...args),
    ])
  ) as unknown as T;
}

/**
 * Gives memoized children callbacks whose identity never changes, so typing or streaming in the
 * parent doesn't re-render them. Callbacks that are `undefined` stay `undefined`.
 */
export function useStableCallbacks<T extends CallbackMap>(callbacks: T): T {
  const latestRef = useRef(callbacks);
  useInsertionEffect(() => {
    latestRef.current = callbacks;
  });
  const definedNames = Object.keys(callbacks)
    .filter((name) => callbacks[name])
    .join(',');
  return useMemo(
    () => createStableCallbacks<T>(definedNames.split(','), () => latestRef.current),
    [definedNames]
  );
}
