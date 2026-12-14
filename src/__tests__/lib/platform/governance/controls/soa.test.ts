/**
 * @jest-environment node
 *
 * SHIELD: Statement of Applicability — the ISO/IEC 42001 pack covers all 38
 * Annex A controls; the attestation check's rules (undecided, not
 * applicable, applicable with or without owner, evidence and a current
 * review); how it combines with observed checks; reading and checking a
 * change; and the CSV export.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { PERMISSIONS, SYSTEM_ROLES, isDeclared, isOrganisationLevel } from "@/lib/rbac/catalog";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN } from "@/constants/route";
import { POSTGRES_MODELS } from "@/lib/offboarding/postgres-models";
import { attestationCheck, emptySoaEntry, reviewDueAt } from "@/lib/platform/governance/controls/attestation";
import { buildControlsExport, evaluateFramework } from "@/lib/platform/governance/controls/evaluate";
import { controlsCsv } from "@/lib/platform/governance/controls/csv";
import { isSafeEvidenceRef, isSoaControl, mergeSoa, parseSoaChange } from "@/lib/platform/governance/controls/soa-input";
import { iso42001Pack } from "@/lib/platform/governance/policy-packs";
import { SOA_GUIDANCE } from "@/constants/messages/en";
import { NOW, goodEvidence, goodSoaEntry } from "../../../../../../test-support/controls-evidence";

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY).toISOString();

const ANNEX_A = [
	"A.2.2", "A.2.3", "A.2.4",
	"A.3.2", "A.3.3",
	"A.4.2", "A.4.3", "A.4.4", "A.4.5", "A.4.6",
	"A.5.2", "A.5.3", "A.5.4", "A.5.5",
	"A.6.1.2", "A.6.1.3", "A.6.2.2", "A.6.2.3", "A.6.2.4", "A.6.2.5", "A.6.2.6", "A.6.2.7", "A.6.2.8",
	"A.7.2", "A.7.3", "A.7.4", "A.7.5", "A.7.6",
	"A.8.2", "A.8.3", "A.8.4", "A.8.5",
	"A.9.2", "A.9.3", "A.9.4",
	"A.10.2", "A.10.3", "A.10.4",
];

describe("ISO/IEC 42001 pack", () => {
	it("covers all 38 Annex A controls, in Annex A order, and is attestable", () => {
		expect(iso42001Pack.attestable).toBe(true);
		expect(iso42001Pack.controls.map((c) => c.control_id)).toEqual(ANNEX_A);
	});

	it("attaches the observed checks that speak to the new controls", () => {
		const checks = (id: string) => iso42001Pack.controls.find((c) => c.control_id === id)!.evidence_checks;
		expect(checks("A.7.5")).toContain("provenance.recorded");
		expect(checks("A.4.3")).toEqual(expect.arrayContaining(["data_protection.enabled", "data_protection.violations"]));
		expect(checks("A.6.2.7")).toEqual(expect.arrayContaining(["audit.active", "provenance.recorded"]));
		expect(checks("A.2.4")).toEqual([]);
	});

	it("leaves the controls no runtime evidence speaks to attested only, as the docs list them", () => {
		const attestedOnly = iso42001Pack.controls.filter((c) => !c.evidence_checks?.length && !c.finding_categories.length).map((c) => c.control_id);
		expect(attestedOnly).toEqual(["A.2.3", "A.2.4", "A.4.6", "A.6.1.2", "A.6.1.3", "A.6.2.2", "A.6.2.3", "A.8.3", "A.8.5", "A.9.3", "A.10.4"]);
	});

	it("has a guidance hint for every control", () => {
		for (const id of ANNEX_A) expect(SOA_GUIDANCE[id]).toEqual(expect.any(String));
	});
});

describe("attestation check", () => {
	it("is no evidence while undecided or when nothing is recorded", () => {
		expect(attestationCheck("iso_42001", undefined, NOW).status).toBe("no_evidence");
		expect(attestationCheck("iso_42001", emptySoaEntry("iso_42001", "A.2.2"), NOW).status).toBe("no_evidence");
	});

	it("is no evidence, saying so, when the entries could not be read", () => {
		const check = attestationCheck("iso_42001", goodSoaEntry("A.2.2"), NOW, false);
		expect(check.status).toBe("no_evidence");
		expect(check.reason).toMatch(/could not be read/);
	});

	it("is not applicable, with the justification, when recorded as not applicable", () => {
		const check = attestationCheck("iso_42001", goodSoaEntry("A.5.5", { applicability: "not_applicable", justification: "No public-facing AI" }), NOW);
		expect(check.status).toBe("not_applicable");
		expect(check.reason).toContain("No public-facing AI");
	});

	it("is met when applicable with an owner, evidence and a review within cadence", () => {
		const check = attestationCheck("iso_42001", goodSoaEntry("A.2.2"), NOW);
		expect(check.status).toBe("met");
		expect(check.id).toBe("soa.attestation");
		expect(check.sources).toEqual(["soa"]);
	});

	it("is a gap naming what is missing: owner, evidence, a review", () => {
		const noOwner = attestationCheck("iso_42001", goodSoaEntry("A.2.2", { owner: "" }), NOW);
		expect(noOwner.status).toBe("gap");
		expect(noOwner.reason).toMatch(/owner/);
		const noEvidence = attestationCheck("iso_42001", goodSoaEntry("A.2.2", { evidenceRef: "  " }), NOW);
		expect(noEvidence.status).toBe("gap");
		expect(noEvidence.reason).toMatch(/evidence/);
		const never = attestationCheck("iso_42001", goodSoaEntry("A.2.2", { lastReviewedAt: null, reviewDueAt: null }), NOW);
		expect(never.status).toBe("gap");
		expect(never.reason).toMatch(/never been reviewed/);
	});

	it("is a gap when the review is overdue, and the reason says so", () => {
		const entry = goodSoaEntry("A.2.2", { lastReviewedAt: daysAgo(100), reviewCadenceDays: 90 });
		const check = attestationCheck("iso_42001", entry, NOW);
		expect(check.status).toBe("gap");
		expect(check.reason).toMatch(/overdue/i);
		expect(check.counts.overdueDays).toBe(10);
		// The same review within a longer cadence is met.
		expect(attestationCheck("iso_42001", { ...entry, reviewCadenceDays: 365 }, NOW).status).toBe("met");
	});

	it("says overdue alongside a missing owner", () => {
		const check = attestationCheck("iso_42001", goodSoaEntry("A.2.2", { owner: "", lastReviewedAt: daysAgo(400) }), NOW);
		expect(check.status).toBe("gap");
		expect(check.reason).toMatch(/owner/);
		expect(check.reason).toMatch(/overdue/i);
	});

	it("computes the next review from the last one and the cadence", () => {
		expect(reviewDueAt("2026-01-01T00:00:00.000Z", 30)).toBe("2026-01-31T00:00:00.000Z");
		expect(reviewDueAt(null, 30)).toBeNull();
	});
});

describe("control status with attestation", () => {
	const withSoa = (entries: Record<string, ReturnType<typeof goodSoaEntry>>) => ({ ...goodEvidence(), soa: { iso_42001: entries } });
	const control = (evidence: ReturnType<typeof goodEvidence>, id: string) => evaluateFramework(iso42001Pack, evidence).controls.find((c) => c.controlId === id)!;

	it("combines the attestation with the observed checks under the worst-status rule", () => {
		// Observed checks are met; an undecided attestation makes it no evidence.
		const undecided = control(withSoa({}), "A.6.2.8");
		expect(undecided.status).toBe("no_evidence");
		expect(undecided.checks[0].id).toBe("soa.attestation");
		expect(undecided.checks.length).toBeGreaterThan(1);
		expect(undecided.attestedOnly).toBe(false);
		// Attested and met: met.
		expect(control(withSoa({ "A.6.2.8": goodSoaEntry("A.6.2.8") }), "A.6.2.8").status).toBe("met");
		// Attested but an observed check is a gap: still a gap.
		const auditGap = { ...withSoa({ "A.6.2.8": goodSoaEntry("A.6.2.8") }), audit: { records: 0 } };
		expect(control(auditGap, "A.6.2.8").status).toBe("gap");
	});

	it("leaves a not-applicable control out of the status whatever was observed, and counts it as not applicable", () => {
		const evidence = { ...withSoa({ "A.6.2.8": goodSoaEntry("A.6.2.8", { applicability: "not_applicable", justification: "Out of scope" }) }), audit: { records: 0 } };
		const framework = evaluateFramework(iso42001Pack, evidence);
		const row = framework.controls.find((c) => c.controlId === "A.6.2.8")!;
		expect(row.status).toBe("not_applicable");
		expect(row.soa?.justification).toBe("Out of scope");
		expect(framework.summary.not_applicable).toBe(1);
	});

	it("rates an attested-only control on its attestation alone, and never marks anything not applicable by itself", () => {
		const framework = evaluateFramework(iso42001Pack, withSoa({}));
		const attestedOnly = framework.controls.filter((c) => c.attestedOnly);
		expect(attestedOnly.length).toBeGreaterThan(0);
		for (const c of attestedOnly) {
			expect(c.checks.map((k) => k.id)).toEqual(["soa.attestation"]);
			expect(c.status).toBe("no_evidence");
		}
		expect(framework.controls.filter((c) => c.status === "not_applicable")).toEqual([]);
		expect(framework.attestable).toBe(true);
	});

	it("does not touch frameworks without a Statement of Applicability", () => {
		const report = buildControlsExport(goodEvidence(), "30d", "owasp_asi", [], "cfg_a");
		for (const c of report.frameworks[0].controls) {
			expect(c.soa).toBeUndefined();
			expect(c.checks.some((k) => k.id === "soa.attestation")).toBe(false);
		}
	});
});

describe("reading a change", () => {
	const base = { framework: "iso_42001", controlId: "A.7.5" };

	it("refuses a non-object, an unknown framework and a control id the pack does not have", () => {
		expect(parseSoaChange("x", NOW)[0]).toEqual(expect.any(String));
		expect(parseSoaChange([], NOW)[0]).toEqual(expect.any(String));
		expect(parseSoaChange({ ...base, framework: "owasp_asi" }, NOW)[0]).toEqual(expect.any(String));
		// SHIELD: EU AI Act — attestable, by its own Article ids only.
		expect(parseSoaChange({ framework: "eu_ai_act", controlId: "Art.27" }, NOW)[0]).toBeNull();
		expect(parseSoaChange({ framework: "eu_ai_act", controlId: "A.7.5" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseSoaChange({ ...base, controlId: "A.99.1" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseSoaChange({ ...base, controlId: "A.7.5; DROP" }, NOW)[0]).toEqual(expect.any(String));
		expect(isSoaControl("iso_42001", "A.7.5")).toBe(true);
		expect(isSoaControl("iso_42001", "__proto__")).toBe(false);
	});

	it("refuses values of the wrong kind or size", () => {
		expect(parseSoaChange({ ...base, applicability: "maybe" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseSoaChange({ ...base, owner: 7 }, NOW)[0]).toEqual(expect.any(String));
		expect(parseSoaChange({ ...base, owner: "x".repeat(201) }, NOW)[0]).toEqual(expect.any(String));
		expect(parseSoaChange({ ...base, reviewCadenceDays: 0 }, NOW)[0]).toEqual(expect.any(String));
		expect(parseSoaChange({ ...base, reviewCadenceDays: 30.5 }, NOW)[0]).toEqual(expect.any(String));
		expect(parseSoaChange({ ...base, lastReviewedAt: "2099-01-01" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseSoaChange({ ...base, lastReviewedAt: "yesterday" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseSoaChange({ ...base, evidenceRef: "javascript:alert(1)" }, NOW)[0]).toEqual(expect.any(String));
	});

	it("accepts a valid change, trims text and records a review for today", () => {
		const [err, change] = parseSoaChange({ ...base, applicability: "applicable", owner: "  Data team ", evidenceRef: "https://wiki.example.com/x", markReviewed: true, databaseConfigId: "cfg_b" }, NOW);
		expect(err).toBeNull();
		expect(change).toEqual({
			framework: "iso_42001",
			controlId: "A.7.5",
			patch: { applicability: "applicable", owner: "Data team", evidenceRef: "https://wiki.example.com/x", lastReviewedAt: NOW.toISOString() },
		});
	});

	it("allows notes as evidence references and only http(s) links", () => {
		expect(isSafeEvidenceRef("SharePoint > AI > SoA folder")).toBe(true);
		expect(isSafeEvidenceRef("https://example.com/a")).toBe(true);
		expect(isSafeEvidenceRef("data:text/html,x")).toBe(false);
		expect(isSafeEvidenceRef("JAVASCRIPT:alert(1)")).toBe(false);
	});

	it("needs a justification for not applicable, whichever field changed", () => {
		const empty = emptySoaEntry("iso_42001", "A.5.5");
		expect(mergeSoa(empty, { applicability: "not_applicable" })[0]).toEqual(expect.any(String));
		const [err, merged] = mergeSoa(empty, { applicability: "not_applicable", justification: "No such systems" });
		expect(err).toBeNull();
		expect(merged!.changed.sort()).toEqual(["applicability", "justification"]);
		// Clearing the justification of a not-applicable entry later is refused too.
		expect(mergeSoa(merged!.after, { justification: "" })[0]).toEqual(expect.any(String));
	});

	it("reports no change when nothing differs", () => {
		const entry = goodSoaEntry("A.7.5");
		const [, merged] = mergeSoa(entry, { owner: entry.owner });
		expect(merged!.changed).toEqual([]);
	});
});

describe("wiring", () => {
	const CLIENT = join(__dirname, "../../../../../..");
	const MIGRATION = readFileSync(join(CLIENT, "prisma/migrations/20261010090000_control_applicability/migration.sql"), "utf8");
	const holders = (permission: string) =>
		SYSTEM_ROLES.filter((r) => r.key !== "owner" && r.permissions.includes(permission))
			.map((r) => r.key)
			.sort();

	it("declares compliance.soa.manage under Compliance, held by administrators and compliance officers, as the migration grants it", () => {
		expect(isDeclared("compliance.soa.manage")).toBe(true);
		expect(PERMISSIONS.find((p) => p.key === "compliance.soa.manage")?.group).toBe("Compliance");
		expect(isOrganisationLevel("compliance.soa.manage")).toBe(false);
		expect(holders("compliance.soa.manage")).toEqual(["admin", "compliance"]);
		const keys = /"key" IN \(([^)]+)\)/.exec(MIGRATION)?.[1] ?? "";
		expect(keys.split(",").map((k) => k.trim().replace(/'/g, "")).sort()).toEqual(holders("compliance.soa.manage"));
		expect(MIGRATION).toContain(`NOT ('compliance.soa.manage' = ANY("permissions"))`);
	});

	it("keeps the change route off the API-key list, and classifies the entries for export and erasure", () => {
		expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).not.toContain("/api/governance/controls/soa");
		expect(POSTGRES_MODELS.ControlApplicability).toEqual(
			expect.objectContaining({ export: expect.objectContaining({ include: true, set: "control_applicability" }), person: expect.objectContaining({ holds: true }) })
		);
	});
});

describe("CSV export", () => {
	it("carries the Statement of Applicability per control, and defuses formulas", () => {
		const evidence = {
			...goodEvidence(),
			soa: { iso_42001: { "A.5.5": goodSoaEntry("A.5.5", { applicability: "not_applicable", justification: "=HYPERLINK(1)", owner: "Risk, Ltd" }) } },
		};
		const csv = controlsCsv(buildControlsExport(evidence, "30d", "iso_42001", [], "cfg_a"));
		const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
		expect(lines[0]).toBe(
			"framework,control_id,title,status,applicability,justification,owner,evidence_ref,review_cadence_days,last_reviewed_at,reviewed_by,review_due_at,attested_only,checks,group,partly_met," +
				"history_from,history_to,history_days_recorded,history_days_not_recorded,history_met_days,history_met_percent,history_gap_days,history_no_evidence_days,history_not_applicable_days,history_first_gap,history_last_gap,history_daily"
		);
		expect(lines).toHaveLength(39);
		const row = lines.find((l) => l.startsWith("iso_42001,A.5.5,"))!;
		expect(row).toContain(",not_applicable,not_applicable,'=HYPERLINK(1),\"Risk, Ltd\",");
		expect(lines.find((l) => l.startsWith("iso_42001,A.2.3,"))).toContain(",no_evidence,undecided,");
	});
});
