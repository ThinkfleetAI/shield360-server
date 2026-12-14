"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { LicenseBannerStatus } from "@/lib/licensing/types";

// SHIELD: licensing — the licence state the playground layout worked out on
// the server, for the banner and the sidebar. Presentation only: the server
// enforces read-only admin on its own (lib/licensing/enforcement.ts).

export type LicenseSnapshot = {
	/** SHIELD360_DEPLOYMENT=self-hosted. */
	required: boolean;
	/** Null when the status could not be worked out; nothing is shown then. */
	banner: LicenseBannerStatus | null;
};

const NOT_REQUIRED: LicenseSnapshot = { required: false, banner: null };

const LicenseSnapshotContext = createContext<LicenseSnapshot>(NOT_REQUIRED);

export function LicenseStatusProvider({ snapshot, children }: { snapshot?: LicenseSnapshot | null; children: ReactNode }) {
	return <LicenseSnapshotContext.Provider value={snapshot || NOT_REQUIRED}>{children}</LicenseSnapshotContext.Provider>;
}

export const useLicenseSnapshot = () => useContext(LicenseSnapshotContext);
