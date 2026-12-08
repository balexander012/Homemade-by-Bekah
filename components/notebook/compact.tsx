"use client";

import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";

const Compact = createContext(false);
function mediaQuery(value: string) {
  return {
    getSnapshot: () => window.matchMedia(value).matches,
    subscribe(change: () => void) {
      const query = window.matchMedia(value);
      query.addEventListener("change", change);
      return () => query.removeEventListener("change", change);
    },
  };
}

const phone = mediaQuery("(width < 700px)");
const mac = mediaQuery("(width >= 1280px)");

export function usePhoneWidth() {
  return useSyncExternalStore(phone.subscribe, phone.getSnapshot, () => false);
}

export function useMacWidth() {
  return useSyncExternalStore(mac.subscribe, mac.getSnapshot, () => false);
}

export function CompactProvider({ compact, children }: { compact: boolean; children: ReactNode }) {
  return <Compact.Provider value={compact}>{children}</Compact.Provider>;
}

export function useCompact() { return useContext(Compact); }
