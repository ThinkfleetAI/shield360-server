"use client";

import { createContext, useContext, type ReactNode } from "react";

// SHIELD: navigation v2 — the flag the playground layout read on the server,
// for the sidebar, the breadcrumbs and page eyebrows. On by default
// (lib/navigation/nav-v2-flag.ts).

const NavV2Context = createContext(false);

export function NavVersionProvider({ navV2, children }: { navV2: boolean; children: ReactNode }) {
	return <NavV2Context.Provider value={navV2}>{children}</NavV2Context.Provider>;
}

export const useNavV2 = () => useContext(NavV2Context);
