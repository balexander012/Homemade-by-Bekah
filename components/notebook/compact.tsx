"use client";

import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";

const Compact = createContext(false);
const phoneWidth = "(width < 700px)";

export function usePhoneWidth() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(phoneWidth).matches,
    () => false,
  );
}

function subscribe(change: () => void) {
  const query = window.matchMedia(phoneWidth);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

export function CompactProvider({ compact, children }: { compact: boolean; children: ReactNode }) {
  return <Compact.Provider value={compact}>{children}</Compact.Provider>;
}

export function useCompact() { return useContext(Compact); }
