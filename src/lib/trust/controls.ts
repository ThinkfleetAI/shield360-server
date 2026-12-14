import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { trustDatabaseConfigId, trustFrameworks, trustOrgId } from "./config";

// SHIELD: trust center — the live controls, from Shield360's own compliance
// workspace.
//
// The rows are the daily control status history (control_status_snapshot)
// of one environment of the trust organization (SHIELD360_TRUST_ORG_ID), the
// platform operator's own. Only the newest recorded day is shown. A public
// row carries the control's id and title from the policy pack, its category,
// a public status and the day it was checked. Never the reason codes, check
// counts, the Statement of Applicability's owner, justification or evidence
// reference, or anything from any other organization: the query names the
// environment, and the environment must belong to the trust organization.

type Env = Record<string, string | undefined>;

export type TrustControlStatus = "passing" | "attention" | "not_applicable";

export type TrustControl = {
	framework: string;
	controlId: string;
	title: string;
	/** ISO/IEC 42001: the Annex A clause ("A.6"); other frameworks: the framework id. */
	category: string;
	status: TrustControlStatus;
	/** yyyy-mm-dd, the UTC day the status is for. */
	lastChecked: string;
};

export type TrustControls = {
	available: boolean;
	/** The UTC day shown (yyyy-mm-dd). */
	asOf: string | null;
	/** When that day's statuses were written. */
	updatedAt: string | null;
	controls: TrustControl[];
	summary: { passing: number; attention: number; notApplicable: number };
};

export const NO_CONTROLS: TrustControls = Object.freeze({
	available: false,
	asOf: null,
	updatedAt: null,
	controls: [],
	summary: { passing: 0, attention: 0, notApplicable: 0 },
}) as TrustControls;

/** A snapshot status as the public sees it. Anything unknown is not shown. */
export function publicStatus(status: string): TrustControlStatus | null {
	if (status === "met") return "passing";
	if (status === "gap" || status === "no_evidence") return "attention";
	if (status === "not_applicable") return "not_applicable";
	return null;
}

/** "A.6.2.7" → "A.6". */
export function iso42001Clause(controlId: string): string | null {
	const match = /^A\.(\d{1,2})\./.exec(controlId);
	return match ? `A.${match[1]}` : null;
}

export type SnapshotRow = { framework: string; controlId: string; status: string; day: Date; createdAt: Date };

const dayKey = (day: Date) => day.toISOString().slice(0, 10);

/** The public rows for one day's snapshots, in pack order; controls a pack does not list are dropped. */
export function toTrustControls(rows: SnapshotRow[], frameworks: string[]): TrustControls {
	if (!rows.length) return NO_CONTROLS;
	const byKey = new Map(rows.map((r) => [`${r.framework}\u0000${r.controlId}`, r]));
	const controls: TrustControl[] = [];
	for (const framework of frameworks) {
		const pack = POLICY_PACKS.find((p) => p.framework === framework);
		if (!pack) continue;
		for (const control of pack.controls) {
			const row = byKey.get(`${framework}\u0000${control.control_id}`);
			const status = row ? publicStatus(row.status) : null;
			if (!row || !status) continue;
			controls.push({
				framework,
				controlId: control.control_id,
				title: control.title,
				category: framework === "iso_42001" ? iso42001Clause(control.control_id) ?? framework : framework,
				status,
				lastChecked: dayKey(row.day),
			});
		}
	}
	if (!controls.length) return NO_CONTROLS;
	const newest = rows.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
	return {
		available: true,
		asOf: dayKey(rows[0]!.day),
		updatedAt: newest.createdAt.toISOString(),
		controls,
		summary: {
			passing: controls.filter((c) => c.status === "passing").length,
			attention: controls.filter((c) => c.status === "attention").length,
			notApplicable: controls.filter((c) => c.status === "not_applicable").length,
		},
	};
}

/** The trust organization's environment the controls come from, or null. */
export async function trustEnvironment(env: Env = process.env): Promise<string | null> {
	const organisationId = trustOrgId(env);
	if (!organisationId) return null;
	const prisma = (await import("@/lib/prisma")).default;
	const named = trustDatabaseConfigId(env);
	if (named) {
		const config = await prisma.databaseConfig.findFirst({ where: { id: named, project: { organisationId } }, select: { id: true } });
		return config?.id ?? null;
	}
	const latest = await prisma.controlStatusSnapshot.findFirst({
		where: { databaseConfig: { project: { organisationId } } },
		orderBy: { day: "desc" },
		select: { databaseConfigId: true },
	});
	return latest?.databaseConfigId ?? null;
}

/** The newest day's controls of the trust environment. */
export async function readTrustControls(env: Env = process.env): Promise<TrustControls> {
	const databaseConfigId = await trustEnvironment(env);
	if (!databaseConfigId) return NO_CONTROLS;
	const frameworks = trustFrameworks(env);
	const prisma = (await import("@/lib/prisma")).default;
	const newest = await prisma.controlStatusSnapshot.findFirst({
		where: { databaseConfigId, framework: { in: frameworks } },
		orderBy: { day: "desc" },
		select: { day: true },
	});
	if (!newest) return NO_CONTROLS;
	const rows = await prisma.controlStatusSnapshot.findMany({
		where: { databaseConfigId, framework: { in: frameworks }, day: newest.day },
		// The public columns only: never reasons or check counts.
		select: { framework: true, controlId: true, status: true, day: true, createdAt: true },
		// One row per control and day: a few hundred at most.
		take: 1000,
	});
	return toTrustControls(rows, frameworks);
}
