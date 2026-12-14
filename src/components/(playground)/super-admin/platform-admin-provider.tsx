"use client";

import { createContext, useContext, type ReactNode } from "react";

// SHIELD: super admin — whether the signed-in person is a platform
// administrator of the hosted SaaS (SHIELD360_PLATFORM_ADMIN_USER_IDS, cloud edition
// only), as the playground layout worked it out on the server. It only
// decides whether Settings shows the Super admin group: every super-admin
// route checks for itself (lib/licensing/issuer-access.ts).

const PlatformAdminContext = createContext(false);

export function PlatformAdminProvider({ platformAdmin, children }: { platformAdmin?: boolean; children: ReactNode }) {
	return <PlatformAdminContext.Provider value={Boolean(platformAdmin)}>{children}</PlatformAdminContext.Provider>;
}

export const usePlatformAdmin = () => useContext(PlatformAdminContext);
