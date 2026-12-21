import { atomWithStorage, createJSONStorage } from "jotai/utils";

/**
 * A setting remembered between starts. By default jotai reads the saved value
 * only once a component using it is on screen, so settings shown only on the
 * Settings page counted as "not set" until that page was opened. getOnInit
 * reads the saved value straight away.
 */
export const stored = <T>(key: string, initial: T) =>
  atomWithStorage<T>(
    key,
    initial,
    // no storage while the pages are being built
    createJSONStorage<T>(() =>
      typeof window === "undefined" ? (undefined as unknown as Storage) : window.localStorage,
    ),
    { getOnInit: true },
  );
