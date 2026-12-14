// SHIELD: NAIC AIS Program — draft answers to Exhibit B from what the
// organisation has set up in Shield360. Two halves:
//
//   loadProgramFacts   reads counts and settings across the organisation's
//                      environments (never telemetry content, never names of
//                      monitored people);
//   suggestionsFor     pure: turns those facts into a suggestion per item —
//                      the program documents of the kinds that usually answer
//                      it, links to the Shield360 pages that evidence it, and
//                      where the facts say something, a draft text.
//
// A suggestion is never stored by itself. The page offers it; taking it saves
// the answer with draft = true, which counts as partial until a person edits
// or confirms it.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { AI_GUARD_KINDS, type AiGuardAction } from "@/lib/platform/collector/ai-guard";
import {
	aiToolsOfSettings,
	customDataKindsOf,
	DEFAULT_ENFORCEMENT_SETTINGS,
	effectiveSettings,
	enforcementView,
	sensitiveAction,
	storedEnforcementSettings,
	type EnforcementChannel,
} from "@/lib/platform/collector/enforcement-settings";
import { itemsOf, type DocumentRef, type EvidenceRef, type ExhibitBForm } from "./exhibit-b";
import { listCommittees, listDocuments, listPeople, listTraining } from "./store";
import { DAY_MS, type CommitteeView, type DocumentKind, type DocumentView, type PersonView, type TrainingView } from "./types";

/** The kinds of data Exhibit B calls nonpublic personal information, as the guards name them. */
export const NPI_KINDS = ["ssn", "payment_card", "iban", "email", "phone"] as const satisfies readonly (typeof AI_GUARD_KINDS)[number][];

export type CoverageFacts = { machine: number; browser: number; proxy: number; ide: number };

export type ProgramFacts = {
	documents: DocumentView[];
	committees: CommitteeView[];
	people: PersonView[];
	training: TrainingView[];
	environments: number;
	/** Enrolled and seen in the last 30 days, by kind of enforcement point. */
	coverage: CoverageFacts;
	enforcement: {
		/** false: the organisation has never saved a policy, so the defaults apply. */
		saved: boolean;
		npi: Record<EnforcementChannel, Partial<Record<(typeof NPI_KINDS)[number], AiGuardAction>>>;
		customKinds: number;
		aiToolsDefault: string;
		vendors: { allow: number; warn: number; block: number };
		warnOverride: boolean;
		fileUploadScan: boolean;
		personalAiAccounts: string;
		approvedModelsMode: string;
		failClosed: boolean;
	};
	/** Environments looking for installed AI apps, local runtimes and MCP servers. */
	aiSoftwareEnvironments: number;
	approvedModelsEnvironments: number;
	companyAccounts: { tenants: number; domains: number };
	intake: { total: number; approved: number; rejected: number; open: number; highRiskApproved: number; withSensitiveData: number };
	inventory: { records: number; approved: number; rejected: number; highRisk: number };
	impact: { total: number; approved: number };
	risks: { total: number; open: number };
	reviews: { held: number; last: string | null };
	audits: { reported: number; last: string | null };
	findings: { open: number };
	changeControl: { requireApproval: boolean };
	transports: { released: number };
};

/** The version of each document that stands: the adopted one, else the newest draft. */
export function currentDocuments(documents: DocumentView[]): DocumentView[] {
	const bySeries = new Map<string, DocumentView>();
	for (const d of documents) {
		if (d.status === "retired" || d.status === "superseded") continue;
		const held = bySeries.get(d.seriesId);
		if (!held || (d.status === "adopted" && held.status !== "adopted") || (d.status === held.status && d.createdAt > held.createdAt)) bySeries.set(d.seriesId, d);
	}
	return Array.from(bySeries.values());
}

const count = (rows: { _count: { _all: number } }[]) => rows.reduce((n, r) => n + r._count._all, 0);

export async function loadProgramFacts(organisationId: string, now: Date): Promise<ProgramFacts> {
	const inOrg = { databaseConfig: { project: { organisationId } } };
	const since = new Date(now.getTime() - 30 * DAY_MS);
	const [
		documents,
		committees,
		people,
		training,
		configs,
		devices,
		policy,
		collectorPolicies,
		approvedModels,
		accounts,
		intakeByStatus,
		intakeHigh,
		intakeData,
		inventory,
		inventoryHigh,
		impact,
		risks,
		reviews,
		audits,
		findingsOpen,
		changeControl,
		transports,
	] = await Promise.all([
		listDocuments(organisationId, now),
		listCommittees(organisationId),
		listPeople(organisationId),
		listTraining(organisationId),
		prisma.databaseConfig.count({ where: { project: { organisationId } } }),
		prisma.collectorDevice.groupBy({ by: ["kind"], where: { ...inOrg, revokedAt: null, lastSeenAt: { gte: since } }, _count: { _all: true } }),
		prisma.enforcementPolicy.findUnique({ where: { organisationId }, select: { settings: true } }),
		prisma.collectorPolicy.count({ where: { ...inOrg, aiSoftware: true } }),
		prisma.approvedModelsPolicy.count({ where: { ...inOrg, enabled: true } }),
		prisma.aiAccountSettings.findUnique({ where: { organisationId }, select: { anthropicOrgIds: true, chatgptWorkspaceIds: true, cursorTeamIds: true, emailDomains: true } }),
		prisma.aiIntakeRequest.groupBy({ by: ["status"], where: inOrg, _count: { _all: true } }),
		prisma.aiIntakeRequest.count({ where: { ...inOrg, status: "approved", riskRating: "high" } }),
		prisma.aiIntakeRequest.count({ where: { ...inOrg, NOT: { dataCategories: { isEmpty: true } } } }),
		prisma.aiInventoryRecord.groupBy({ by: ["statusOverride"], where: inOrg, _count: { _all: true } }),
		prisma.aiInventoryRecord.count({ where: { ...inOrg, riskRating: "high" } }),
		prisma.impactAssessment.groupBy({ by: ["status"], where: inOrg, _count: { _all: true } }),
		prisma.aiRisk.groupBy({ by: ["status"], where: inOrg, _count: { _all: true } }),
		prisma.managementReview.aggregate({ where: { ...inOrg, status: { in: ["held", "signed_off"] } }, _count: { _all: true }, _max: { meetingDate: true } }),
		prisma.internalAudit.aggregate({ where: { ...inOrg, status: "reported" }, _count: { _all: true }, _max: { reportedAt: true } }),
		prisma.complianceFinding.count({ where: { ...inOrg, status: { notIn: ["closed", "accepted"] } } }),
		prisma.policyChangeControl.findUnique({ where: { organisationId }, select: { requireApproval: true } }),
		prisma.transport.count({ where: { organisationId, status: "released" } }),
	]);

	const coverage: CoverageFacts = { machine: 0, browser: 0, proxy: 0, ide: 0 };
	for (const d of devices) if (d.kind in coverage) coverage[d.kind as keyof CoverageFacts] = d._count._all;

	const settings = effectiveSettings(policy ? storedEnforcementSettings(policy.settings) : DEFAULT_ENFORCEMENT_SETTINGS);
	const view = enforcementView(settings);
	const npiOf = (channel: EnforcementChannel) => Object.fromEntries(NPI_KINDS.map((k) => [k, sensitiveAction(settings, channel, k)]));
	const tools = aiToolsOfSettings(settings);
	const vendors = { allow: 0, warn: 0, block: 0 };
	for (const [vendor, action] of Object.entries(tools)) if (vendor !== "default") vendors[action] += 1;

	const intakeCount = (status: string) => intakeByStatus.find((r) => r.status === status)?._count._all ?? 0;
	const inventoryCount = (status: string) => inventory.find((r) => r.statusOverride === status)?._count._all ?? 0;
	const dayOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

	return {
		documents,
		committees,
		people,
		training,
		environments: configs,
		coverage,
		enforcement: {
			saved: !!policy,
			npi: { browser: npiOf("browser"), proxy: npiOf("proxy"), coding_agents: npiOf("coding_agents") },
			customKinds: customDataKindsOf(settings).length,
			aiToolsDefault: tools.default ?? "allow",
			vendors,
			warnOverride: view.aiWarnOverride,
			fileUploadScan: view.fileUploadScan,
			personalAiAccounts: view.personalAiAccounts,
			approvedModelsMode: view.approvedModelsMode,
			failClosed: view.guardFailClosed,
		},
		aiSoftwareEnvironments: collectorPolicies,
		approvedModelsEnvironments: approvedModels,
		companyAccounts: {
			tenants: (accounts?.anthropicOrgIds.length ?? 0) + (accounts?.chatgptWorkspaceIds.length ?? 0) + (accounts?.cursorTeamIds.length ?? 0),
			domains: accounts?.emailDomains.length ?? 0,
		},
		intake: {
			total: count(intakeByStatus),
			approved: intakeCount("approved"),
			rejected: intakeCount("rejected"),
			open: intakeCount("submitted") + intakeCount("in_review") + intakeCount("more_info"),
			highRiskApproved: intakeHigh,
			withSensitiveData: intakeData,
		},
		inventory: { records: count(inventory), approved: inventoryCount("approved"), rejected: inventoryCount("rejected"), highRisk: inventoryHigh },
		impact: { total: count(impact), approved: impact.filter((r) => r.status === "approved" || r.status === "superseded").reduce((n, r) => n + r._count._all, 0) },
		risks: { total: count(risks), open: risks.filter((r) => r.status === "open" || r.status === "treating").reduce((n, r) => n + r._count._all, 0) },
		reviews: { held: reviews._count._all, last: dayOf(reviews._max.meetingDate) },
		audits: { reported: audits._count._all, last: dayOf(audits._max.reportedAt) },
		findings: { open: findingsOpen },
		changeControl: { requireApproval: changeControl?.requireApproval === true },
		transports: { released: transports },
	};
}

// --------------------------------------------------------------- suggestions

export type Suggestion = { text: string; documentRefs: DocumentRef[]; evidenceRefs: EvidenceRef[] };

function documentsOfKinds(documents: DocumentView[], kinds: DocumentKind[]): DocumentRef[] {
	const current = currentDocuments(documents);
	return kinds.flatMap((kind) => current.filter((d) => d.kind === kind)).map((d) => ({ documentId: d.id, section: "", page: "" }));
}

const program = (facts: ProgramFacts) => currentDocuments(facts.documents).find((d) => d.kind === "program" && d.status === "adopted") ?? null;

/** The draft text for one item, from the facts; "" when the facts say nothing about it. */
export function draftText(form: ExhibitBForm, id: string, facts: ProgramFacts): string {
	const m = getMessage();
	const p = program(facts);
	const roles = facts.people.filter((x) => x.kind === "accountable_role");
	const smes = facts.people.filter((x) => x.kind === "sme");
	const programText = p ? m.NAIC_DRAFT_PROGRAM(p) : "";
	const governance = facts.committees.length ? m.NAIC_DRAFT_GOVERNANCE(facts.committees) : "";
	const accountability = roles.length || smes.length ? m.NAIC_DRAFT_ACCOUNTABILITY(roles, smes.length) : "";
	const training = facts.training.length ? m.NAIC_DRAFT_TRAINING(facts.training) : "";
	const effectiveness = facts.reviews.held || facts.audits.reported ? m.NAIC_DRAFT_EFFECTIVENESS(facts.reviews, facts.audits, facts.findings.open) : "";
	const change = m.NAIC_DRAFT_CHANGE(facts.changeControl.requireApproval, facts.transports.released);
	const intake = facts.intake.total ? m.NAIC_DRAFT_INTAKE(facts.intake) : "";
	const risk = facts.risks.total || facts.impact.total ? m.NAIC_DRAFT_RISK(facts.risks, facts.impact) : "";
	const join = (...parts: string[]) => parts.filter(Boolean).join("\n\n");
	const key = `${form}:${id}`;
	switch (key) {
		case "checklist:1":
		case "narrative:N1":
			return programText;
		case "checklist:2":
			return p ? m.NAIC_DRAFT_INVOLVEMENT(p) : "";
		case "checklist:2a":
		case "narrative:N3":
			return governance;
		case "narrative:N2":
		case "narrative:N16":
			return roles.length ? m.NAIC_DRAFT_ROLES(roles) : "";
		case "checklist:2b":
			return join(accountability, training);
		case "narrative:N6":
			return accountability;
		case "checklist:3c":
		case "checklist:3e":
		case "narrative:N12a":
			return join(risk, intake);
		case "checklist:3i":
			return m.NAIC_DRAFT_NPI(facts);
		case "checklist:3l":
			return training;
		case "checklist:3m":
		case "narrative:N13":
			return intake;
		case "checklist:3o":
		case "narrative:N11":
		case "narrative:N12b":
		case "narrative:N17":
			return change;
		case "checklist:3p":
		case "narrative:N5":
			return effectiveness;
		case "narrative:N18a":
			return m.NAIC_DRAFT_DISCOVERY(facts);
		case "narrative:N18b":
			return m.NAIC_DRAFT_NPI(facts);
		case "narrative:N18c":
			return m.NAIC_DRAFT_ASSISTANTS(facts);
		case "narrative:N18d":
			return m.NAIC_DRAFT_HIGH_RISK(facts);
		default:
			return "";
	}
}

export function suggestionsFor(form: ExhibitBForm, facts: ProgramFacts): Map<string, Suggestion> {
	const m = getMessage();
	const out = new Map<string, Suggestion>();
	for (const def of itemsOf(form)) {
		if (def.heading) continue;
		const suggestion: Suggestion = {
			text: draftText(form, def.id, facts),
			documentRefs: documentsOfKinds(facts.documents, def.documentKinds),
			evidenceRefs: def.evidence.map((kind) => ({ kind, ref: "", label: m.NAIC_EVIDENCE_LABELS[kind] ?? kind })),
		};
		if (suggestion.text || suggestion.documentRefs.length || suggestion.evidenceRefs.length) out.set(def.id, suggestion);
	}
	return out;
}
