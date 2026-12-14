// SHIELD: Statement of Applicability — the stored entries.
//
// One row per control a person recorded something about, in one database
// config (environment), as the AI inventory and the risk register are scoped.
// Every read and write names the config the request resolved to; a config id
// in a request body is never used.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { textNames, type PersonIdentity } from "@/lib/platform/governance/inventory/records";
import { POLICY_PACKS, type PolicyPack } from "@/lib/platform/governance/policy-packs";
import type { GovernancePolicyFramework } from "@/types/governance-report";
import { emptySoaEntry, reviewDueAt } from "./attestation";
import { attestablePacks, isSoaControl, mergeSoa, type SoaChange, type SoaField } from "./soa-input";
import { APPLICABILITY, type Applicability, type SoaEntry } from "./types";

export type SoaByFramework = Partial<Record<string, Record<string, SoaEntry>>>;

type Row = {
	framework: string;
	controlId: string;
	applicability: string;
	justification: string;
	owner: string;
	evidenceRef: string;
	reviewCadenceDays: number;
	lastReviewedAt: Date | null;
	reviewedBy: string;
	updatedAt: Date;
};

const SELECT = {
	framework: true,
	controlId: true,
	applicability: true,
	justification: true,
	owner: true,
	evidenceRef: true,
	reviewCadenceDays: true,
	lastReviewedAt: true,
	reviewedBy: true,
	updatedAt: true,
} as const;

export function toSoaEntry(row: Row): SoaEntry {
	const applicability: Applicability = (APPLICABILITY as readonly string[]).includes(row.applicability) ? (row.applicability as Applicability) : "undecided";
	const lastReviewedAt = row.lastReviewedAt ? row.lastReviewedAt.toISOString() : null;
	return {
		framework: row.framework as GovernancePolicyFramework,
		controlId: row.controlId,
		applicability,
		justification: row.justification,
		owner: row.owner,
		evidenceRef: row.evidenceRef,
		reviewCadenceDays: row.reviewCadenceDays,
		lastReviewedAt,
		reviewedBy: row.reviewedBy,
		reviewDueAt: reviewDueAt(lastReviewedAt, row.reviewCadenceDays),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** Every recorded entry of the environment, by framework and control id; controls no pack has any more are left out. */
export async function readSoaEntries(tenantId: string, packs: PolicyPack[] = POLICY_PACKS): Promise<SoaByFramework> {
	const frameworks = attestablePacks(packs).map((p) => p.framework);
	if (!frameworks.length) return {};
	const rows = (await prisma.controlApplicability.findMany({
		where: { databaseConfigId: tenantId, framework: { in: frameworks } },
		select: SELECT,
	})) as Row[];
	const out: SoaByFramework = {};
	for (const row of rows) {
		if (!isSoaControl(row.framework, row.controlId, packs)) continue;
		(out[row.framework] ??= {})[row.controlId] = toSoaEntry(row);
	}
	return out;
}

/** One framework's entries, every control of the pack included (undecided where nothing is recorded), in pack order. */
export async function listSoa(tenantId: string, framework: GovernancePolicyFramework, packs: PolicyPack[] = POLICY_PACKS): Promise<SoaEntry[]> {
	const pack = attestablePacks(packs).find((p) => p.framework === framework);
	if (!pack) return [];
	const recorded = (await readSoaEntries(tenantId, [pack]))[framework] ?? {};
	return pack.controls.map((c) => recorded[c.control_id] ?? emptySoaEntry(framework, c.control_id));
}

// ---------------------------------------------------------------- people

// The justification, owner, evidence reference and reviewer are free text a
// person may be named in. A person export includes every entry that names
// them; erasure clears those fields and keeps the entry. A justification is
// replaced with a neutral one rather than cleared, so a control recorded as
// not applicable still says why there was one.

const PERSON_TEXT_FIELDS = ["justification", "owner", "evidenceRef", "reviewedBy"] as const;
type PersonTextField = (typeof PERSON_TEXT_FIELDS)[number];

export const PERSON_SOA_FIELDS = {
	id: true,
	databaseConfigId: true,
	framework: true,
	controlId: true,
	applicability: true,
	justification: true,
	owner: true,
	evidenceRef: true,
	reviewedBy: true,
	lastReviewedAt: true,
	updatedAt: true,
} as const;

function searchable(identity: PersonIdentity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map((v) => v.trim()).filter((v) => v.length >= 3)));
}

/** The entries in these configs whose free text names the person. */
export async function soaEntriesNamingPerson(configIds: string[], identity: PersonIdentity) {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	const candidates = await prisma.controlApplicability.findMany({
		where: {
			databaseConfigId: { in: configIds },
			OR: identities.flatMap((value) => PERSON_TEXT_FIELDS.map((field) => ({ [field]: { contains: value, mode: "insensitive" as const } }))),
		},
		select: PERSON_SOA_FIELDS,
	});
	return candidates.filter((row) => PERSON_TEXT_FIELDS.some((field) => textNames(row[field], identities)));
}

/** Clears every free-text field that names the person. Returns the entries changed. */
export async function eraseSoaEntriesNamingPerson(configIds: string[], identity: PersonIdentity): Promise<number> {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return 0;
	const rows = await soaEntriesNamingPerson(configIds, identity);
	let changed = 0;
	for (const row of rows) {
		const data: Partial<Record<PersonTextField, string>> = {};
		for (const field of PERSON_TEXT_FIELDS) {
			if (textNames(row[field], identities)) data[field] = field === "justification" ? getMessage().SOA_JUSTIFICATION_ERASED : "";
		}
		if (!Object.keys(data).length) continue;
		await prisma.controlApplicability.update({ where: { id: row.id }, data });
		changed += 1;
	}
	return changed;
}

export type SoaSaved ={ before: SoaEntry; after: SoaEntry; changed: SoaField[] };

/**
 * Applies a change to one control's entry in the environment. Returns a
 * refusal message when the result is not allowed (not applicable without a
 * justification), else what it was, what it is and which fields changed.
 */
export async function saveSoaEntry(tenantId: string, change: SoaChange, userId: string): Promise<[string | null, SoaSaved | null]> {
	const key = { databaseConfigId: tenantId, framework: change.framework, controlId: change.controlId };
	const existing = (await prisma.controlApplicability.findUnique({
		where: { databaseConfigId_framework_controlId: key },
		select: SELECT,
	})) as Row | null;
	const before = existing ? toSoaEntry(existing) : emptySoaEntry(change.framework, change.controlId);
	const [refusal, merged] = mergeSoa(before, change.patch);
	if (refusal || !merged) return [refusal, null];
	if (!merged.changed.length) return [null, { before, after: before, changed: [] }];

	const a = merged.after;
	const data = {
		applicability: a.applicability,
		justification: a.justification,
		owner: a.owner,
		evidenceRef: a.evidenceRef,
		reviewCadenceDays: a.reviewCadenceDays,
		lastReviewedAt: a.lastReviewedAt ? new Date(a.lastReviewedAt) : null,
		reviewedBy: a.reviewedBy,
		updatedByUserId: userId,
		...(merged.changed.includes("lastReviewedAt") ? { reviewRecordedByUserId: userId } : {}),
	};
	const saved = (await prisma.controlApplicability.upsert({
		where: { databaseConfigId_framework_controlId: key },
		create: { ...key, ...data },
		update: data,
		select: SELECT,
	})) as Row;
	return [null, { before, after: toSoaEntry(saved), changed: merged.changed }];
}
