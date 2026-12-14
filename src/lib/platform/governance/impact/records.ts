// SHIELD: AI system impact assessments — the stored records.
//
// Every read and write names the database config (environment) the request
// resolved to; an assessment in another one is not found, and a config id in
// a request body is never used. A step is applied only if the assessment is
// still as it was read (status and updatedAt), so two people acting at once
// cannot both move it. Each step writes an event with who and when.
//
// Versions: one asset has at most one version being worked on (draft or in
// review). A new version starts from the latest one's judgements with fresh
// facts; approving it supersedes the version approved before.
//
// Approving also records what the assessment concluded where the rest of the
// platform reads it: the asset's risk rating (and review date) in the AI
// inventory, through the inventory's own save, and, when asked, a risk in the
// register for each harm whose residual risk is high.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { textNames, type PersonIdentity } from "@/lib/platform/governance/inventory/records";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import { asFacts } from "./facts";
import { isFundamentalRight } from "@/lib/platform/governance/eu-ai-act/types";
import type { AssessmentChange, AssessmentCreate } from "./input";
import { scopeAssets } from "./scope";
import {
	ASSESSMENT_LIMITS,
	EMPTY_SECTIONS,
	GUARD_SETTINGS,
	HARM_CATEGORIES,
	MITIGATION_KINDS,
	OPEN_STATUSES,
	RESIDUAL_LEVELS,
	SECTION_FIELDS,
	isAssessmentStatus,
	isOverdue,
	type AssessmentDetail,
	type AssessmentEvent,
	type AssessmentEventAction,
	type AssessmentStatus,
	type AssessmentSummary,
	type AssessmentView,
	type AssetAssessmentRow,
	type Harm,
	type HarmCategory,
	type HumanSections,
	type ImpactFacts,
	type Mitigation,
	type ResidualLevel,
} from "./types";
import { applyStep, editable, type WorkflowRefusal } from "./workflow";

export type Refusal = { err: string; status: 400 | 403 | 404 | 409 };

// ---------------------------------------------------------------- rows and views

export type AssessmentRow = {
	id: string;
	databaseConfigId: string;
	assetKey: string;
	assetName: string;
	assetType: string;
	version: number;
	status: string;
	periodDays: number;
	facts: unknown;
	factsAt: Date | null;
	factsFrozenAt: Date | null;
	purpose: string;
	context: string;
	affectedGroups: string[];
	affectedNotes: string;
	harms: unknown;
	mitigations: unknown;
	mitigationNotes: string;
	residualRisk: string | null;
	residualNotes: string;
	oversight: string | null;
	oversightNotes: string;
	societalImpact: string | null;
	societalNotes: string;
	decision: string | null;
	decisionNotes: string;
	fundamentalRights?: string[];
	friaUsage?: string;
	friaGovernance?: string;
	friaNotification?: string;
	createdByUserId: string | null;
	submittedByUserId: string | null;
	submittedAt: Date | null;
	approvedByUserId: string | null;
	approvedAt: Date | null;
	nextReviewDate: Date | null;
	supersededAt: Date | null;
	supersededById: string | null;
	riskIds: string[];
	createdAt: Date;
	updatedAt: Date;
};

export const SELECT = {
	id: true,
	databaseConfigId: true,
	assetKey: true,
	assetName: true,
	assetType: true,
	version: true,
	status: true,
	periodDays: true,
	facts: true,
	factsAt: true,
	factsFrozenAt: true,
	purpose: true,
	context: true,
	affectedGroups: true,
	affectedNotes: true,
	harms: true,
	mitigations: true,
	mitigationNotes: true,
	residualRisk: true,
	residualNotes: true,
	oversight: true,
	oversightNotes: true,
	societalImpact: true,
	societalNotes: true,
	decision: true,
	decisionNotes: true,
	// SHIELD: EU AI Act Art. 27.
	fundamentalRights: true,
	friaUsage: true,
	friaGovernance: true,
	friaNotification: true,
	createdByUserId: true,
	submittedByUserId: true,
	submittedAt: true,
	approvedByUserId: true,
	approvedAt: true,
	nextReviewDate: true,
	supersededAt: true,
	supersededById: true,
	riskIds: true,
	createdAt: true,
	updatedAt: true,
} as const;

/** The list's columns: no facts and no text. */
const LIST_SELECT = {
	id: true,
	assetKey: true,
	assetName: true,
	assetType: true,
	version: true,
	status: true,
	residualRisk: true,
	approvedAt: true,
	nextReviewDate: true,
	createdAt: true,
} as const;

const EVENT_SELECT = { id: true, action: true, fromStatus: true, toStatus: true, changed: true, actorUserId: true, createdAt: true } as const;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const dayOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const oneOf = <T extends string>(list: readonly T[], value: unknown): T | null => (typeof value === "string" && (list as readonly string[]).includes(value) ? (value as T) : null);

/** Harms as stored, kept to the shape the screens expect; anything else is dropped. */
export function storedHarms(value: unknown): Harm[] {
	if (!Array.isArray(value)) return [];
	return value
		.filter((h) => h && typeof h === "object" && oneOf(HARM_CATEGORIES, (h as Harm).category))
		.map((h) => ({
			category: (h as Harm).category,
			likelihood: Number((h as Harm).likelihood) || 1,
			severity: Number((h as Harm).severity) || 1,
			residual: oneOf(RESIDUAL_LEVELS, (h as Harm).residual) ?? "low",
			notes: typeof (h as Harm).notes === "string" ? (h as Harm).notes : "",
		}));
}

export function storedMitigations(value: unknown): Mitigation[] {
	if (!Array.isArray(value)) return [];
	return value
		.filter((x) => x && typeof x === "object" && oneOf(MITIGATION_KINDS, (x as Mitigation).kind) && typeof (x as Mitigation).ref === "string")
		.map((x) => ({ kind: (x as Mitigation).kind, ref: (x as Mitigation).ref }))
		.filter((x) => x.kind !== "guard" || (GUARD_SETTINGS as readonly string[]).includes(x.ref));
}

export function sectionsOf(row: AssessmentRow): HumanSections {
	return {
		purpose: row.purpose,
		context: row.context,
		affectedGroups: row.affectedGroups as HumanSections["affectedGroups"],
		affectedNotes: row.affectedNotes,
		harms: storedHarms(row.harms),
		mitigations: storedMitigations(row.mitigations),
		mitigationNotes: row.mitigationNotes,
		residualRisk: oneOf(RESIDUAL_LEVELS, row.residualRisk),
		residualNotes: row.residualNotes,
		oversight: row.oversight as HumanSections["oversight"],
		oversightNotes: row.oversightNotes,
		societalImpact: row.societalImpact as HumanSections["societalImpact"],
		societalNotes: row.societalNotes,
		decision: row.decision as HumanSections["decision"],
		decisionNotes: row.decisionNotes,
		fundamentalRights: (row.fundamentalRights ?? []).filter(isFundamentalRight),
		friaUsage: row.friaUsage ?? "",
		friaGovernance: row.friaGovernance ?? "",
		friaNotification: row.friaNotification ?? "",
	};
}

const statusOf = (value: string): AssessmentStatus => (isAssessmentStatus(value) ? value : "draft");

export function toAssessmentView(row: AssessmentRow, now = new Date()): AssessmentView {
	const status = statusOf(row.status);
	const nextReviewDate = dayOf(row.nextReviewDate);
	return {
		id: row.id,
		assetKey: row.assetKey,
		assetName: row.assetName,
		assetType: row.assetType,
		version: row.version,
		status,
		periodDays: row.periodDays,
		facts: asFacts(row.facts),
		factsAt: iso(row.factsAt),
		factsFrozenAt: iso(row.factsFrozenAt),
		...sectionsOf(row),
		createdByUserId: row.createdByUserId,
		submittedByUserId: row.submittedByUserId,
		submittedAt: iso(row.submittedAt),
		approvedByUserId: row.approvedByUserId,
		approvedAt: iso(row.approvedAt),
		nextReviewDate,
		supersededAt: iso(row.supersededAt),
		supersededById: row.supersededById,
		riskIds: row.riskIds,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		overdue: isOverdue(status, nextReviewDate, now),
	};
}

type EventRow = { id: string; action: string; fromStatus: string | null; toStatus: string; changed: string[]; actorUserId: string | null; createdAt: Date };

export const toAssessmentEvent = (e: EventRow): AssessmentEvent => ({
	id: e.id,
	action: e.action as AssessmentEventAction,
	fromStatus: e.fromStatus ? statusOf(e.fromStatus) : null,
	toStatus: statusOf(e.toStatus),
	changed: e.changed,
	actorUserId: e.actorUserId,
	at: e.createdAt.toISOString(),
});

// ---------------------------------------------------------------- the list

export type ListRow = { id: string; assetKey: string; assetName: string; assetType: string; version: number; status: string; residualRisk: string | null; approvedAt: Date | null; nextReviewDate: Date | null; createdAt: Date };

export async function listAssessmentRows(tenantId: string): Promise<ListRow[]> {
	return (await prisma.impactAssessment.findMany({
		where: { databaseConfigId: tenantId },
		select: LIST_SELECT,
		orderBy: [{ assetKey: "asc" }, { version: "desc" }],
		take: ASSESSMENT_LIMITS.list,
	})) as ListRow[];
}

/**
 * One row per asset: every asset with an assessment, and every in-scope asset
 * of the inventory without one. `assets` is null when the inventory could not
 * be read; then nothing is known to be in scope.
 */
export function buildAssetRows(rows: ListRow[], assets: InventoryAsset[] | null, now: Date): { rows: AssetAssessmentRow[]; summary: AssessmentSummary } {
	const byAsset = new Map<string, ListRow[]>();
	for (const r of rows) {
		const list = byAsset.get(r.assetKey) ?? [];
		list.push(r);
		byAsset.set(r.assetKey, list);
	}
	const inventory = new Map((assets ?? []).map((a) => [a.key, a]));
	const scoped = new Set(scopeAssets(assets ?? []).map((a) => a.key));
	const keys = new Set<string>([...Array.from(byAsset.keys()), ...Array.from(scoped)]);
	const out: AssetAssessmentRow[] = [];
	const summary: AssessmentSummary = { inScope: 0, assessed: 0, missing: 0, overdue: 0, inReview: 0, drafts: 0 };
	for (const key of Array.from(keys)) {
		const versions = (byAsset.get(key) ?? []).sort((a, b) => b.version - a.version);
		const asset = inventory.get(key);
		const approved = versions.find((v) => v.status === "approved") ?? null;
		const open = versions.find((v) => (OPEN_STATUSES as readonly string[]).includes(v.status)) ?? null;
		const current = approved
			? {
					id: approved.id,
					version: approved.version,
					approvedAt: iso(approved.approvedAt),
					nextReviewDate: dayOf(approved.nextReviewDate),
					overdue: isOverdue("approved", dayOf(approved.nextReviewDate), now),
					residualRisk: oneOf(RESIDUAL_LEVELS, approved.residualRisk) as ResidualLevel | null,
				}
			: null;
		const row: AssetAssessmentRow = {
			assetKey: key,
			assetName: asset?.name ?? versions[0]?.assetName ?? key,
			assetType: asset?.type ?? versions[0]?.assetType ?? "",
			inScope: scoped.has(key),
			current,
			open: open ? { id: open.id, version: open.version, status: statusOf(open.status) } : null,
			latestStatus: versions[0] ? statusOf(versions[0].status) : null,
			versions: versions.length,
		};
		out.push(row);
		if (open?.status === "in_review") summary.inReview += 1;
		if (open?.status === "draft") summary.drafts += 1;
		if (!row.inScope) continue;
		summary.inScope += 1;
		if (!current) summary.missing += 1;
		else if (current.overdue) summary.overdue += 1;
		else summary.assessed += 1;
	}
	// Worst first: overdue, then in scope and never approved, then the rest by name.
	const rank = (r: AssetAssessmentRow) => (r.current?.overdue ? 0 : r.inScope && !r.current ? 1 : r.open?.status === "in_review" ? 2 : 3);
	out.sort((a, b) => rank(a) - rank(b) || a.assetName.localeCompare(b.assetName) || a.assetKey.localeCompare(b.assetKey));
	return { rows: out, summary };
}

// ---------------------------------------------------------------- one assessment

async function readRow(tenantId: string, id: string): Promise<AssessmentRow | null> {
	return (await prisma.impactAssessment.findFirst({ where: { id, databaseConfigId: tenantId }, select: SELECT })) as AssessmentRow | null;
}

export async function getAssessment(tenantId: string, id: string, now = new Date()): Promise<AssessmentDetail | null> {
	const row = await readRow(tenantId, id);
	if (!row) return null;
	const [events, versions] = await Promise.all([
		prisma.impactAssessmentEvent.findMany({ where: { assessmentId: id, databaseConfigId: tenantId }, select: EVENT_SELECT, orderBy: { createdAt: "asc" }, take: 500 }),
		prisma.impactAssessment.findMany({
			where: { databaseConfigId: tenantId, assetKey: row.assetKey },
			select: { id: true, version: true, status: true, approvedAt: true, nextReviewDate: true, supersededAt: true, createdAt: true },
			orderBy: { version: "desc" },
			take: ASSESSMENT_LIMITS.versions,
		}),
	]);
	return {
		...toAssessmentView(row, now),
		events: (events as EventRow[]).map(toAssessmentEvent),
		versions: versions.map((v) => ({
			id: v.id,
			version: v.version,
			status: statusOf(v.status),
			approvedAt: iso(v.approvedAt),
			nextReviewDate: dayOf(v.nextReviewDate),
			supersededAt: iso(v.supersededAt),
			createdAt: v.createdAt.toISOString(),
		})),
	};
}

/** The assessment fields a new version starts from: the latest version's judgements. */
function carriedSections(latest: AssessmentRow | null): HumanSections {
	return latest ? sectionsOf(latest) : EMPTY_SECTIONS();
}

const sectionData = (s: Partial<HumanSections>) => {
	const data: Record<string, unknown> = { ...s };
	if (s.harms) data.harms = s.harms as unknown as object;
	if (s.mitigations) data.mitigations = s.mitigations as unknown as object;
	return data;
};

async function event(tenantId: string, assessmentId: string, action: AssessmentEventAction, fromStatus: AssessmentStatus | null, toStatus: AssessmentStatus, changed: string[], actorUserId: string | null) {
	await prisma.impactAssessmentEvent.create({ data: { assessmentId, databaseConfigId: tenantId, action, fromStatus, toStatus, changed, actorUserId } });
}

export type AssessmentDeps = {
	facts: (tenantId: string, assetKey: string, periodDays: number, now: Date) => Promise<ImpactFacts>;
	saveInventoryRating: (tenantId: string, assetKey: string, rating: ResidualLevel, rationale: string, userId: string, now: Date) => Promise<{ before: string | null; after: string | null } | null>;
	createRisk: (tenantId: string, risk: { title: string; description: string; category: string; likelihood: number; impact: number; assetKeys: string[]; reviewDate: Date | null }, userId: string, now: Date) => Promise<string>;
};

const liveDeps: AssessmentDeps = {
	facts: async (tenantId, assetKey, periodDays, now) => (await import("./sources")).readFacts(tenantId, assetKey, periodDays, now),
	saveInventoryRating: async (tenantId, assetKey, rating, rationale, userId, now) => {
		const { saveRecord } = await import("@/lib/platform/governance/inventory/records");
		const [err, saved] = await saveRecord(tenantId, assetKey, { riskRating: rating, riskRationale: rationale, reviewedAt: now }, userId, now);
		if (err || !saved) return null;
		return { before: saved.before?.riskRating ?? null, after: saved.after.riskRating };
	},
	createRisk: async (tenantId, risk, userId, now) => {
		const { createRisk } = await import("@/lib/platform/governance/risk/records");
		const view = await createRisk(tenantId, { ...risk, category: risk.category as never, status: "open" }, userId, now);
		return view.id;
	},
};

/** Whether the asset is one the inventory knows: seen over the period, or recorded in the register. */
async function assetKnown(tenantId: string, facts: ImpactFacts): Promise<boolean> {
	if (facts.asset.found) return true;
	return !!(await prisma.aiInventoryRecord.findUnique({ where: { databaseConfigId_assetKey: { databaseConfigId: tenantId, assetKey: facts.asset.key } }, select: { id: true } }));
}

const uniqueViolation = (err: unknown) => !!err && typeof err === "object" && (err as { code?: string }).code === "P2002";

/**
 * Starts a version of the asset's assessment, pre-filled with the facts over
 * the period and the latest version's judgements. Refused while a version is
 * still being worked on. This is what an intake or approval request calls to
 * have an assessment started for a new AI system.
 */
export async function createAssessment(tenantId: string, input: AssessmentCreate, userId: string, now = new Date(), deps: AssessmentDeps = liveDeps): Promise<[Refusal | null, AssessmentView | null]> {
	const m = getMessage();
	const existing = (await prisma.impactAssessment.findMany({
		where: { databaseConfigId: tenantId, assetKey: input.assetKey },
		select: SELECT,
		orderBy: { version: "desc" },
		take: 1,
	})) as AssessmentRow[];
	const latest = existing[0] ?? null;
	if (latest && (OPEN_STATUSES as readonly string[]).includes(latest.status)) return [{ err: m.IMPACT_OPEN_VERSION_EXISTS, status: 409 }, null];
	const facts = await deps.facts(tenantId, input.assetKey, input.periodDays, now);
	if (!latest && !(await assetKnown(tenantId, facts))) return [{ err: m.INVENTORY_ASSET_NOT_FOUND, status: 404 }, null];
	try {
		const row = (await prisma.impactAssessment.create({
			data: {
				databaseConfigId: tenantId,
				assetKey: input.assetKey,
				assetName: facts.asset.name.slice(0, 200),
				assetType: facts.asset.type,
				version: (latest?.version ?? 0) + 1,
				status: "draft",
				periodDays: input.periodDays,
				facts: facts as unknown as object,
				factsAt: now,
				...sectionData(carriedSections(latest)),
				createdByUserId: userId,
				updatedByUserId: userId,
			},
			select: SELECT,
		})) as AssessmentRow;
		await event(tenantId, row.id, "create", null, "draft", latest ? ["carriedFrom"] : [], userId);
		return [null, toAssessmentView(row, now)];
	} catch (err) {
		// Two people starting the same version at once: one wins.
		if (uniqueViolation(err)) return [{ err: m.IMPACT_OPEN_VERSION_EXISTS, status: 409 }, null];
		throw err;
	}
}

export type AssessmentEffects = {
	inventory: { recorded: boolean; before: string | null; after: string | null } | null;
	risksCreated: string[];
	superseded: string[];
	failed: string[];
};

export type AssessmentSaved = { before: AssessmentView; after: AssessmentView; changed: string[]; action: string; effects: AssessmentEffects | null };

const HARM_RISK_CATEGORY: Record<HarmCategory, string> = {
	privacy: "data_leakage",
	discrimination: "compliance",
	safety: "other",
	security: "other",
	misinformation: "other",
	intellectual_property: "compliance",
	environmental: "other",
	labour: "other",
};

/** Applies an update, a refresh or a step of the workflow to one assessment of the environment. */
export async function changeAssessment(
	tenantId: string,
	id: string,
	change: AssessmentChange,
	userId: string,
	now = new Date(),
	deps: AssessmentDeps = liveDeps
): Promise<[Refusal | WorkflowRefusal | null, AssessmentSaved | null]> {
	const m = getMessage();
	const row = await readRow(tenantId, id);
	if (!row) return [{ err: m.IMPACT_NOT_FOUND, status: 404 }, null];
	const before = toAssessmentView(row, now);

	let data: Record<string, unknown> = {};
	let changed: string[] = [];
	let toStatus: AssessmentStatus = before.status;
	if (change.action === "update" || change.action === "refresh_facts") {
		if (!editable(before.status)) return [{ err: m.IMPACT_LOCKED, status: 409 }, null];
		if (change.action === "update") {
			const current = sectionsOf(row) as unknown as Record<string, unknown>;
			const patch = change.patch as Record<string, unknown>;
			for (const field of SECTION_FIELDS) {
				if (patch[field] === undefined) continue;
				if (JSON.stringify(patch[field]) === JSON.stringify(current[field])) continue;
				data[field] = patch[field];
				changed.push(field);
			}
			if (!changed.length) return [null, { before, after: before, changed: [], action: "update", effects: null }];
			data = sectionData(data as Partial<HumanSections>);
		} else {
			const periodDays = change.periodDays ?? row.periodDays;
			const facts = await deps.facts(tenantId, row.assetKey, periodDays, now);
			data = { facts: facts as unknown as object, factsAt: now, periodDays };
			changed = periodDays !== row.periodDays ? ["facts", "periodDays"] : ["facts"];
		}
	} else {
		const [refusal, step] = applyStep(
			{ status: before.status, createdByUserId: row.createdByUserId, submittedByUserId: row.submittedByUserId, sections: sectionsOf(row) },
			change.action,
			userId,
			now,
			change.action === "approve" ? { nextReviewDate: change.nextReviewDate } : {}
		);
		if (refusal || !step) return [refusal, null];
		data = step.patch;
		changed = step.changed;
		toStatus = step.to;
	}

	// Only if nobody changed it since it was read.
	const { count } = await prisma.impactAssessment.updateMany({
		where: { id, databaseConfigId: tenantId, status: before.status, updatedAt: row.updatedAt },
		data: { ...data, updatedByUserId: userId },
	});
	if (count !== 1) return [{ err: m.IMPACT_CHANGED_MEANWHILE, status: 409 }, null];
	await event(tenantId, id, change.action, before.status, toStatus, changed, userId);

	const effects = change.action === "approve" ? await approvalEffects(tenantId, row, change.createRisks, userId, now, deps) : null;
	const saved = await readRow(tenantId, id);
	return [null, { before, after: saved ? toAssessmentView(saved, now) : before, changed, action: change.action, effects }];
}

/**
 * What approving a version changes elsewhere. The approval itself is already
 * stored; an effect that fails is named in `failed` and does not undo it.
 */
async function approvalEffects(tenantId: string, row: AssessmentRow, createRisks: boolean, userId: string, now: Date, deps: AssessmentDeps): Promise<AssessmentEffects> {
	const m = getMessage();
	const effects: AssessmentEffects = { inventory: null, risksCreated: [], superseded: [], failed: [] };

	// 1. The version approved before is superseded by this one.
	const previous = await prisma.impactAssessment.findMany({
		where: { databaseConfigId: tenantId, assetKey: row.assetKey, status: "approved", NOT: { id: row.id } },
		select: { id: true },
	});
	for (const p of previous) {
		const { count } = await prisma.impactAssessment.updateMany({
			where: { id: p.id, databaseConfigId: tenantId, status: "approved" },
			data: { status: "superseded", supersededAt: now, supersededById: row.id },
		});
		if (count === 1) {
			await event(tenantId, p.id, "supersede", "approved", "superseded", ["supersededById"], userId);
			effects.superseded.push(p.id);
		}
	}

	const sections = sectionsOf(row);
	// 2. The residual risk becomes the asset's risk rating in the inventory, and approving it is a review.
	if (sections.residualRisk) {
		try {
			const saved = await deps.saveInventoryRating(tenantId, row.assetKey, sections.residualRisk, m.IMPACT_INVENTORY_RATIONALE(row.version, now.toISOString().slice(0, 10)), userId, now);
			effects.inventory = saved ? { recorded: true, ...saved } : { recorded: false, before: null, after: null };
			if (!saved) effects.failed.push("inventory");
		} catch {
			effects.failed.push("inventory");
		}
	}

	// 3. A risk in the register for each harm whose residual risk is high.
	if (createRisks) {
		const nextReview = await prisma.impactAssessment.findFirst({ where: { id: row.id, databaseConfigId: tenantId }, select: { nextReviewDate: true } });
		for (const harm of sections.harms.filter((h) => h.residual === "high")) {
			try {
				const label = m.IMPACT_HARM_LABELS[harm.category] || harm.category;
				const riskId = await deps.createRisk(
					tenantId,
					{
						title: m.IMPACT_RISK_TITLE(label, row.assetName || row.assetKey).slice(0, 200),
						description: m.IMPACT_RISK_DESCRIPTION(row.version, label),
						category: HARM_RISK_CATEGORY[harm.category],
						likelihood: harm.likelihood,
						impact: harm.severity,
						assetKeys: [row.assetKey],
						reviewDate: nextReview?.nextReviewDate ?? null,
					},
					userId,
					now
				);
				effects.risksCreated.push(riskId);
			} catch {
				effects.failed.push(`risk:${harm.category}`);
			}
		}
		if (effects.risksCreated.length) {
			await prisma.impactAssessment.updateMany({ where: { id: row.id, databaseConfigId: tenantId }, data: { riskIds: effects.risksCreated } });
		}
	}
	return effects;
}

// ---------------------------------------------------------------- the checks, the alert and the evidence

/** Each assessment's asset, status and review date, for the controls' coverage. */
export async function coverageRows(tenantId: string): Promise<{ assetKey: string; status: AssessmentStatus; nextReviewDate: string | null }[]> {
	const rows = await prisma.impactAssessment.findMany({
		where: { databaseConfigId: tenantId, status: { in: ["approved", "in_review"] } },
		select: { assetKey: true, status: true, nextReviewDate: true },
		take: 10_000,
	});
	return rows.map((r) => ({ assetKey: r.assetKey, status: statusOf(r.status), nextReviewDate: dayOf(r.nextReviewDate) }));
}

export type AssessmentWithEvents = AssessmentView & { events: AssessmentEvent[] };

/** Every assessment started before `until`, with its steps, for the evidence package. At most `limit` + 1 rows, so the caller can tell it was cut. */
export async function assessmentsForEvidence(tenantId: string, until: Date, limit: number, now = new Date()): Promise<AssessmentWithEvents[]> {
	const rows = (await prisma.impactAssessment.findMany({
		where: { databaseConfigId: tenantId, createdAt: { lt: until } },
		select: SELECT,
		orderBy: [{ assetKey: "asc" }, { version: "asc" }],
		take: limit + 1,
	})) as AssessmentRow[];
	if (!rows.length) return [];
	const events = (await prisma.impactAssessmentEvent.findMany({
		where: { databaseConfigId: tenantId, assessmentId: { in: rows.map((r) => r.id) } },
		select: { ...EVENT_SELECT, assessmentId: true },
		orderBy: { createdAt: "asc" },
	})) as (EventRow & { assessmentId: string })[];
	const byAssessment = new Map<string, AssessmentEvent[]>();
	for (const e of events) {
		const list = byAssessment.get(e.assessmentId) ?? [];
		list.push(toAssessmentEvent(e));
		byAssessment.set(e.assessmentId, list);
	}
	return rows.map((r) => ({ ...toAssessmentView(r, now), events: byAssessment.get(r.id) ?? [] }));
}

// ---------------------------------------------------------------- people

// The judgements are free text a person may be named in. A person export
// includes every assessment that names them; erasure clears that text (and a
// harm's notes) and keeps the assessment, its choices, its facts (counts and
// ids only) and its steps.

const PERSON_TEXT_FIELDS = ["purpose", "context", "affectedNotes", "mitigationNotes", "residualNotes", "oversightNotes", "societalNotes", "decisionNotes", "friaUsage", "friaGovernance", "friaNotification"] as const;
type PersonTextField = (typeof PERSON_TEXT_FIELDS)[number];

export const PERSON_ASSESSMENT_FIELDS = {
	id: true,
	databaseConfigId: true,
	assetKey: true,
	version: true,
	status: true,
	harms: true,
	createdAt: true,
	updatedAt: true,
	...Object.fromEntries(PERSON_TEXT_FIELDS.map((f) => [f, true])),
} as Record<string, true>;

function searchable(identity: PersonIdentity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map((v) => v.trim()).filter((v) => v.length >= 3)));
}

type PersonRow = Record<PersonTextField, string> & { id: string; harms: unknown };

const harmNotesName = (harms: unknown, identities: string[]) => storedHarms(harms).some((h) => textNames(h.notes, identities));

/** The assessments in these configs whose text names the person. */
export async function impactAssessmentsNamingPerson(configIds: string[], identity: PersonIdentity) {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	// Harm notes live inside JSON, so candidates are read and decided here; the table is small per environment.
	const rows = (await prisma.impactAssessment.findMany({ where: { databaseConfigId: { in: configIds } }, select: PERSON_ASSESSMENT_FIELDS, take: 20_000 })) as unknown as PersonRow[];
	return rows.filter((row) => PERSON_TEXT_FIELDS.some((field) => textNames(row[field], identities)) || harmNotesName(row.harms, identities));
}

/** Clears every piece of text that names the person. Returns the assessments changed. */
export async function eraseImpactAssessmentsNamingPerson(configIds: string[], identity: PersonIdentity): Promise<number> {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return 0;
	const rows = await impactAssessmentsNamingPerson(configIds, identity);
	let changed = 0;
	for (const row of rows) {
		const data: Record<string, unknown> = {};
		for (const field of PERSON_TEXT_FIELDS) if (textNames(row[field], identities)) data[field] = "";
		if (harmNotesName(row.harms, identities)) data.harms = storedHarms(row.harms).map((h) => (textNames(h.notes, identities) ? { ...h, notes: "" } : h)) as unknown as object;
		if (!Object.keys(data).length) continue;
		await prisma.impactAssessment.update({ where: { id: row.id }, data });
		changed += 1;
	}
	return changed;
}
