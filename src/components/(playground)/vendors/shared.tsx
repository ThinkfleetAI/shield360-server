"use client";

import getMessage from "@/constants/messages";
import { Chip } from "@/components/(playground)/data-gateway/shared";
import type { RequirementResult, RequirementState, VendorRow, VendorSummary } from "@/lib/platform/governance/vendors/assess";
import type { DueDiligenceStatus, StandardInForce, Vendor } from "@/lib/platform/governance/vendors/types";

// SHIELD: third-party vendor oversight — what the page's parts share.

export type SystemOption = { key: string; name: string; type: string };
export type FindingOption = { id: string; title: string; severity: string; status: string };

export type VendorList = {
	rows: VendorRow[];
	summary: VendorSummary;
	standard: StandardInForce;
	inventoryRead: boolean;
	canManage: boolean;
	options: { systems: SystemOption[]; findings: FindingOption[] } | null;
};

/** A vendor the inventory saw, to record: its key, name and category. */
export type Prefill = Pick<Vendor, "vendorKey" | "name" | "category">;

const STATUS_TONES: Record<DueDiligenceStatus, "ok" | "warn" | "bad" | "neutral"> = { current: "ok", expiring: "warn", missing: "bad", not_applicable: "neutral" };
const STATE_TONES: Record<RequirementState, "ok" | "warn" | "bad" | "neutral"> = { met: "ok", expiring: "warn", expired: "bad", missing: "bad", not_applicable: "neutral" };

export function DueDiligenceChip({ status }: { status: DueDiligenceStatus }) {
	return <Chip tone={STATUS_TONES[status]}>{getMessage().VENDORS_DD_STATUS_LABELS[status]}</Chip>;
}

export function RequirementChip({ result }: { result: RequirementResult }) {
	const m = getMessage();
	const label = m.VENDORS_REQUIREMENT_LABELS[result.requirement] ?? result.requirement;
	const state = m.VENDORS_REQUIREMENT_STATE_LABELS[result.state];
	return (
		<Chip tone={STATE_TONES[result.state]} title={result.expiresAt ? m.VENDORS_EXPIRES_ON(result.expiresAt) : undefined}>
			{`${label}: ${state}`}
		</Chip>
	);
}

/** Yes, no, or not recorded, for a contract term or a system's flag. */
export function yesNo(value: boolean | null | undefined): string {
	const m = getMessage();
	return value === true ? m.VENDORS_YES : value === false ? m.VENDORS_NO : m.VENDORS_NOT_RECORDED;
}
