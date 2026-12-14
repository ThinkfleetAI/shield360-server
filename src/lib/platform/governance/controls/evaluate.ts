// SHIELD: control status by framework — from checks to controls.
//
// Pure. A control's status is the worst of its applicable checks:
//
//     gap  >  no_evidence  >  met
//
// and a check that is not applicable is left out. A control with no
// applicable check is not applicable itself. Each check is computed once per
// report and shared by every control that names it.

import getMessage from "@/constants/messages";
import { POLICY_PACKS, type PolicyPack, type PolicyPackControl } from "@/lib/platform/governance/policy-packs";
import type { GovernancePolicyFramework } from "@/types/governance-report";
import { CHECKS, findingsCheck, type ControlEvidence } from "./checks";
import { CONTROL_EVIDENCE } from "./mapping";
// SHIELD: Statement of Applicability.
import { attestationCheck, derivedNotApplicableCheck, emptySoaEntry } from "./attestation";
import { CHECK_STATUSES, CONTROL_TARGETS, EVIDENCE_SOURCES } from "./types";
// SHIELD: compliance per app, and SDK-only monitoring.
import { reportScope, scopeCheck } from "./scope";
import type {
	CheckResult,
	CheckStatus,
	ControlStatusRow,
	ControlsExport,
	ControlsReport,
	EvidenceCheckId,
	EvidenceSourceId,
	FrameworkControls,
	FrameworkCoverage,
	FrameworkSummary,
	PeriodId,
	StatusSummary,
} from "./types";

const RANK: Record<Exclude<CheckStatus, "not_applicable">, number> = { met: 1, no_evidence: 2, gap: 3 };

/** The worst applicable status; not applicable when nothing applies. */
export function worstStatus(statuses: CheckStatus[]): CheckStatus {
	let worst: CheckStatus = "not_applicable";
	for (const s of statuses) {
		if (s === "not_applicable") continue;
		if (worst === "not_applicable" || RANK[s] > RANK[worst]) worst = s;
	}
	return worst;
}

/** The evidence checks a control names: its own, else the mapping for its pack. */
export function evidenceChecksOf(pack: Pick<PolicyPack, "id">, control: Pick<PolicyPackControl, "control_id" | "evidence_checks">): EvidenceCheckId[] {
	return control.evidence_checks ?? CONTROL_EVIDENCE[pack.id]?.[control.control_id] ?? [];
}

export function summarise(controls: Pick<ControlStatusRow, "status">[]): StatusSummary {
	const summary: StatusSummary = { met: 0, gap: 0, no_evidence: 0, not_applicable: 0, total: controls.length };
	for (const c of controls) summary[c.status] += 1;
	return summary;
}

/** Runs each check once, on first use. */
export function checkRunner(evidence: ControlEvidence) {
	const done = new Map<EvidenceCheckId, CheckResult>();
	return (id: EvidenceCheckId): CheckResult => {
		let result = done.get(id);
		if (!result) {
			// SHIELD: labelled for an app's report, and answered for SDK-only monitoring.
			result = scopeCheck(evidence, CHECKS[id](evidence));
			done.set(id, result);
		}
		return result;
	};
}

export function evaluateFramework(pack: PolicyPack, evidence: ControlEvidence, run = checkRunner(evidence)): FrameworkControls {
	const m = getMessage();
	const controls: ControlStatusRow[] = pack.controls.map((control) => {
		const checks = evidenceChecksOf(pack, control).map(run);
		if (control.finding_categories.length) checks.push(scopeCheck(evidence, findingsCheck(evidence, control.finding_categories)));
		const row: ControlStatusRow = {
			id: `${pack.id}/${control.control_id}`,
			framework: pack.framework,
			controlId: control.control_id,
			title: control.title,
			...(control.rationale ? { rationale: control.rationale } : {}),
			// SHIELD: the framework's wording and the category it sits in, where the pack carries them.
			...(control.text ? { text: control.text } : {}),
			...(control.group ? { group: control.group } : {}),
			findingCategories: control.finding_categories,
			status: worstStatus(checks.map((c) => c.status)),
			checks,
		};
		// SHIELD: Statement of Applicability — the attestation joins the observed
		// checks under the same worst-status rule; a control attested as not
		// applicable leaves the status, whatever was observed.
		if (pack.attestable) {
			const recorded = evidence.soa?.[pack.framework]?.[control.control_id];
			// SHIELD: EU AI Act — an undecided control the organisation's roles and systems rule out is not applicable, with the reason.
			const derived = evidence.derivedApplicability?.[pack.framework]?.[control.control_id];
			const undecided = evidence.soa !== null && (!recorded || recorded.applicability === "undecided");
			const ruledOut = undecided && derived?.applicable === false;
			const attestation = scopeCheck(evidence, ruledOut ? derivedNotApplicableCheck(pack.framework, derived.reason, evidence.now) : attestationCheck(pack.framework, recorded, evidence.now, evidence.soa !== null));
			row.attestedOnly = !checks.length;
			row.soa = recorded ?? emptySoaEntry(pack.framework, control.control_id);
			if (derived) row.derived = derived;
			row.checks = [attestation, ...checks];
			row.status = recorded?.applicability === "not_applicable" || ruledOut ? "not_applicable" : worstStatus(row.checks.map((c) => c.status));
		}
		if (isPartial(row)) row.partial = true;
		return row;
	});
	return {
		id: pack.framework,
		packId: pack.id,
		name: m.CONTROLS_FRAMEWORK_LABELS[pack.framework] || pack.framework,
		version: pack.version,
		summary: summarise(controls),
		...(pack.attestable ? { attestable: true, coverage: coverageOf(controls) } : {}),
		...(pack.groups?.length ? { groups: pack.groups.map((g) => ({ ...g })) } : {}),
		...(pack.source ? { source: { ...pack.source } } : {}),
		controls,
	};
}

/** SHIELD: not met, yet at least one applicable check is met: the control is partly evidenced. */
export function isPartial(row: Pick<ControlStatusRow, "status" | "checks">): boolean {
	return (row.status === "gap" || row.status === "no_evidence") && row.checks.some((c) => c.status === "met");
}

/** SHIELD: how completely an attestable framework's controls are covered (types.ts FrameworkCoverage). */
export function coverageOf(controls: ControlStatusRow[]): FrameworkCoverage {
	const coverage: FrameworkCoverage = { controls: controls.length, withStatus: 0, observed: 0, attestedOnly: 0, decided: 0, notApplicable: 0, partial: 0 };
	for (const c of controls) {
		if ((CHECK_STATUSES as readonly string[]).includes(c.status)) coverage.withStatus += 1;
		if (c.attestedOnly) coverage.attestedOnly += 1;
		else coverage.observed += 1;
		const applicability = c.soa?.applicability ?? "undecided";
		if (applicability !== "undecided") coverage.decided += 1;
		if (applicability === "not_applicable") coverage.notApplicable += 1;
		if (c.partial) coverage.partial += 1;
	}
	return coverage;
}

export const FRAMEWORK_IDS: GovernancePolicyFramework[] = POLICY_PACKS.map((p) => p.framework);

export const isFrameworkId = (value: unknown): value is GovernancePolicyFramework =>
	typeof value === "string" && (FRAMEWORK_IDS as string[]).includes(value);

function periodOf(evidence: ControlEvidence, periodId: PeriodId) {
	return { id: periodId, start: evidence.window.start.toISOString(), end: evidence.window.end.toISOString() };
}

function evaluateAll(evidence: ControlEvidence, packs: PolicyPack[]) {
	const run = checkRunner(evidence);
	return packs.map((pack) => evaluateFramework(pack, evidence, run));
}

/** SHIELD: compliance per app — the report's scope, and whether the organisation is SDK-only. Nothing on an environment report of an organisation with computers. */
function scopeFields(evidence: ControlEvidence, unavailable: EvidenceSourceId[]): Pick<ControlsReport, "scope" | "sdkOnly"> {
	return {
		...(evidence.scope ? { scope: reportScope(evidence.scope, EVIDENCE_SOURCES.filter((s) => !unavailable.includes(s))) } : {}),
		...(evidence.sdkOnly ? { sdkOnly: true } : {}),
	};
}

const summaryOf = ({ controls: _controls, groups: _groups, source: _source, ...rest }: FrameworkControls): FrameworkSummary => rest;

/** The page's report: every framework's counts, and the selected framework's controls. */
export function buildControlsReport(
	evidence: ControlEvidence,
	periodId: PeriodId,
	framework: GovernancePolicyFramework,
	unavailable: EvidenceSourceId[],
	packs: PolicyPack[] = POLICY_PACKS
): ControlsReport {
	const all = evaluateAll(evidence, packs);
	const selected = all.find((f) => f.id === framework) ?? all[0];
	return {
		schemaVersion: 1,
		generatedAt: evidence.now.toISOString(),
		period: periodOf(evidence, periodId),
		disclaimer: getMessage().CONTROLS_DISCLAIMER,
		targets: CONTROL_TARGETS,
		frameworks: all.map(summaryOf),
		framework: selected,
		unavailable,
		...scopeFields(evidence, unavailable),
	};
}

/** The export: every framework (or the one asked for) in full, for an evidence package. */
export function buildControlsExport(
	evidence: ControlEvidence,
	periodId: PeriodId,
	framework: GovernancePolicyFramework | null,
	unavailable: EvidenceSourceId[],
	databaseConfigId: string,
	packs: PolicyPack[] = POLICY_PACKS
): ControlsExport {
	const all = evaluateAll(evidence, packs);
	return {
		schemaVersion: 1,
		generatedAt: evidence.now.toISOString(),
		period: periodOf(evidence, periodId),
		disclaimer: getMessage().CONTROLS_DISCLAIMER,
		targets: CONTROL_TARGETS,
		environment: { databaseConfigId },
		frameworks: framework ? all.filter((f) => f.id === framework) : all,
		unavailable,
		...scopeFields(evidence, unavailable),
	};
}
