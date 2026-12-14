// SHIELD: licensing — the issuer's shapes (Settings → Super admin → Licences).
// Types only: safe to import from client components.

import type { LicenseModuleEntry } from "@/lib/licensing/types";
import type { CompanyWideTerms } from "@/lib/usage/shared";

export type IssuedLicenseStatus = "active" | "scheduled" | "expired" | "revoked";

/** One issued licence as the list shows it: never the licence string. */
export type IssuedLicenseView = {
	id: string;
	licenseId: string;
	kind: "base" | "addon";
	customerName: string;
	customerId: string | null;
	seats: number;
	/** SHIELD: the machine collector limit; null: none. */
	collectors: number | null;
	/** SHIELD: usage metering — monitored people, production apps, company-wide terms; null: none. */
	users: number | null;
	apps: number | null;
	companyWide: CompanyWideTerms | null;
	/** SHIELD: a trial licence (lib/licensing/trial.ts). */
	trial: boolean;
	/** Null: every module. */
	modules: LicenseModuleEntry[] | null;
	features: string[];
	notBefore: string;
	expiresAt: string;
	graceDays: number;
	deploymentId: string | null;
	kid: string;
	note: string | null;
	issuedByUserId: string;
	/** The issuer's email or name, where the user still exists. */
	issuedBy: string | null;
	createdAt: string;
	revokedAt: string | null;
	revokeReason: string | null;
	status: IssuedLicenseStatus;
	/** SHIELD: customer portal — the portal customer and registered install, when issued through it. */
	portalCustomerId?: string | null;
	portalDeploymentId?: string | null;
};

/** One licence with its licence string, for a platform administrator only. */
export type IssuedLicenseDetail = IssuedLicenseView & { token: string };

export type SigningKeyState = {
	configured: boolean;
	kid: string;
	problem?: "not_configured" | "unreadable" | "not_ed25519" | "kid_unlisted" | "mismatch";
};

export type IssuedLicenseList = {
	licenses: IssuedLicenseView[];
	signing: SigningKeyState;
};
