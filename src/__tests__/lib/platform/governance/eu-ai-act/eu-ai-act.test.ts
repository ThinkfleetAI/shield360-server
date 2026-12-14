/**
 * @jest-environment node
 *
 * SHIELD: EU AI Act (Regulation (EU) 2024/1689) — the pack covers every
 * operator Article, by its own number and title; which Articles apply is
 * derived from the roles and systems and never overrides a person's
 * decision; the Art. 73 deadlines; each check's met, gap and not applicable;
 * the statement's statuses; and the request bodies.
 */
import { CHECKS } from "@/lib/platform/governance/controls/checks";
import { evaluateFramework } from "@/lib/platform/governance/controls/evaluate";
import { CONTROL_EVIDENCE } from "@/lib/platform/governance/controls/mapping";
import { euAiActPack } from "@/lib/platform/governance/policy-packs/eu-ai-act";
import { deriveApplicability, deriveOne } from "@/lib/platform/governance/eu-ai-act/applicability";
import { OBLIGATIONS } from "@/lib/platform/governance/eu-ai-act/obligations";
import { deadlineRule, isLate, isOverdue, reportingDeadline } from "@/lib/platform/governance/eu-ai-act/deadlines";
import { friaMissing } from "@/lib/platform/governance/eu-ai-act/fria";
import { annexIvRows, missingItems } from "@/lib/platform/governance/eu-ai-act/tech-doc";
// SHIELD: dataset registry.
import { dataDocumented } from "@/lib/platform/datasets/evidence";
import { buildStatement, obligationStatus, summariseObligations } from "@/lib/platform/governance/eu-ai-act/statement";
import { incidentRefusal, parseIncidentCreate, parseLiteracyCsv, parseProfile, parseScreening, parseSystemChange, systemRefusal } from "@/lib/platform/governance/eu-ai-act/input";
import { literacyCoverage } from "@/lib/platform/governance/eu-ai-act/records";
import { emptyEuProfile, EU_AI_ACT_SOURCE, type EuProfile } from "@/lib/platform/governance/eu-ai-act/types";
import type { ControlEvidence } from "@/lib/platform/governance/controls/checks";
import { NOW, euSystem, goodEuEvidence, goodEvidence } from "../../../../../../test-support/controls-evidence";

const DAY = 86_400_000;
const profile = (patch: Partial<EuProfile> = {}): EuProfile => ({ ...emptyEuProfile(), configured: true, roles: ["deployer"], ...patch });
const withEu = (patch: Partial<NonNullable<ControlEvidence["euAiAct"]>>, extra: Partial<ControlEvidence> = {}): ControlEvidence => ({
	...goodEvidence(),
	euAiAct: { ...goodEuEvidence(), ...patch },
	...extra,
});

describe("the pack", () => {
	// Article numbers and titles as published in OJ L, 2024/1689 (checked 2026-10-14).
	const OJ_TITLES: Record<string, string> = {
		"Art.4": "AI literacy",
		"Art.5": "Prohibited AI practices",
		"Art.6": "Classification rules for high-risk AI systems",
		"Art.9": "Risk management system",
		"Art.10": "Data and data governance",
		"Art.11": "Technical documentation",
		"Art.12": "Record-keeping",
		"Art.13": "Transparency and provision of information to deployers",
		"Art.14": "Human oversight",
		"Art.15": "Accuracy, robustness and cybersecurity",
		"Art.16": "Obligations of providers of high-risk AI systems",
		"Art.17": "Quality management system",
		"Art.18": "Documentation keeping",
		"Art.19": "Automatically generated logs",
		"Art.20": "Corrective actions and duty of information",
		"Art.21": "Cooperation with competent authorities",
		"Art.22": "Authorised representatives of providers of high-risk AI systems",
		"Art.23": "Obligations of importers",
		"Art.24": "Obligations of distributors",
		"Art.25": "Responsibilities along the AI value chain",
		"Art.26": "Obligations of deployers of high-risk AI systems",
		"Art.27": "Fundamental rights impact assessment for high-risk AI systems",
		"Art.43": "Conformity assessment",
		"Art.47": "EU declaration of conformity",
		"Art.48": "CE marking",
		"Art.49": "Registration",
		"Art.50": "Transparency obligations for providers and deployers of certain AI systems",
		"Art.53": "Obligations for providers of general-purpose AI models",
		"Art.54": "Authorised representatives of providers of general-purpose AI models",
		"Art.55": "Obligations of providers of general-purpose AI models with systemic risk",
		"Art.72": "Post-market monitoring by providers and post-market monitoring plan for high-risk AI systems",
		"Art.73": "Reporting of serious incidents",
		"Art.86": "Right to explanation of individual decision-making",
	};

	it("covers every operator Article, in the Regulation's order, with its published title, and is attestable", () => {
		expect(euAiActPack.attestable).toBe(true);
		expect(euAiActPack.controls.map((c) => c.control_id)).toEqual(Object.keys(OJ_TITLES));
		for (const c of euAiActPack.controls) expect([c.control_id, c.title]).toEqual([c.control_id, OJ_TITLES[c.control_id]]);
		expect(EU_AI_ACT_SOURCE.url).toBe("https://eur-lex.europa.eu/eli/reg/2024/1689/oj");
	});

	it("knows each Article's chapter, roles and scope, and declares its own checks (no legacy mapping)", () => {
		expect(Object.keys(OBLIGATIONS).sort()).toEqual(euAiActPack.controls.map((c) => c.control_id).sort());
		expect(CONTROL_EVIDENCE["eu-ai-act"]).toBeUndefined();
		for (const c of euAiActPack.controls) expect(Array.isArray(c.evidence_checks)).toBe(true);
		// Art. 113: Chapters I and II from 2 February 2025, Chapter V from 2 August 2025, the rest from 2 August 2026.
		expect(OBLIGATIONS["Art.5"].appliesFrom).toBe("2025-02-02");
		expect(OBLIGATIONS["Art.53"].appliesFrom).toBe("2025-08-02");
		// SHIELD: the AI Omnibus moved Chapter III Sections 1 to 3 (Art. 6 to 27), and only those.
		for (const article of ["Art.6", "Art.9", "Art.17", "Art.22", "Art.26", "Art.27"]) expect(OBLIGATIONS[article].appliesFrom).toBe("2027-12-02");
		for (const article of ["Art.43", "Art.49", "Art.50", "Art.72", "Art.73", "Art.86"]) expect(OBLIGATIONS[article].appliesFrom).toBe("2026-08-02");
	});
});

describe("Art. 73 deadlines", () => {
	const aware = new Date("2026-10-01T09:00:00.000Z");
	it("is 15 days in general, 10 after a death, 2 for critical infrastructure or a widespread infringement", () => {
		expect(deadlineRule("health", false)).toEqual({ days: 15, basis: "73(2)" });
		expect(deadlineRule("fundamental_rights", false)).toEqual({ days: 15, basis: "73(2)" });
		expect(deadlineRule("property_environment", false)).toEqual({ days: 15, basis: "73(2)" });
		expect(deadlineRule("death", false)).toEqual({ days: 10, basis: "73(4)" });
		expect(deadlineRule("critical_infrastructure", false)).toEqual({ days: 2, basis: "73(3)" });
		expect(deadlineRule("health", true)).toEqual({ days: 2, basis: "73(3)" });
		expect(deadlineRule("death", true)).toEqual({ days: 2, basis: "73(3)" });
		expect(reportingDeadline(aware, "health", false).toISOString()).toBe("2026-10-16T09:00:00.000Z");
		expect(reportingDeadline(aware, "death", false).toISOString()).toBe("2026-10-11T09:00:00.000Z");
		expect(reportingDeadline(aware, "critical_infrastructure", false).toISOString()).toBe("2026-10-03T09:00:00.000Z");
	});

	it("is overdue only while open with no report past the deadline; an initial report stops the clock and can be late", () => {
		const deadlineAt = reportingDeadline(aware, "critical_infrastructure", false);
		const open = { status: "open" as const, deadlineAt, initialReportAt: null, reportSentAt: null };
		expect(isOverdue(open, new Date(deadlineAt.getTime() - 1))).toBe(false);
		expect(isOverdue(open, new Date(deadlineAt.getTime() + 1))).toBe(true);
		expect(isOverdue({ ...open, status: "not_serious" }, new Date(deadlineAt.getTime() + DAY))).toBe(false);
		const initial = { ...open, initialReportAt: new Date(deadlineAt.getTime() - DAY) };
		expect(isOverdue(initial, new Date(deadlineAt.getTime() + DAY))).toBe(false);
		expect(isLate(initial)).toBe(false);
		expect(isLate({ ...open, reportSentAt: new Date(deadlineAt.getTime() + 1) })).toBe(true);
	});
});

describe("which Articles apply", () => {
	it("derives nothing from an empty profile", () => {
		for (const d of Object.values(deriveApplicability(emptyEuProfile(), []))) expect(d.applicable).toBeNull();
	});

	it("rules out an Article for a role the organization does not hold, with the reason", () => {
		const d = deriveApplicability(profile({ roles: ["deployer"] }), [euSystem({ riskClass: "minimal" })]);
		expect(d["Art.16"]).toEqual({ applicable: false, reason: expect.stringMatching(/Provider/) });
		expect(d["Art.53"].applicable).toBe(false);
		expect(d["Art.4"].applicable).toBe(true);
		expect(d["Art.5"].applicable).toBe(true);
		expect(d["Art.26"]).toEqual({ applicable: false, reason: expect.stringMatching(/no AI system classified as high-risk/) });
	});

	it("does not know while a system that would decide it is unclassified", () => {
		const d = deriveApplicability(profile({ roles: ["provider"] }), [euSystem({ riskClass: "unclassified" })]);
		expect(d["Art.9"].applicable).toBeNull();
		expect(d["Art.50"].applicable).toBeNull();
	});

	it("brings in the provider's high-risk Articles only for a high-risk system it provides", () => {
		const provided = euSystem({ riskClass: "high_risk", systemRole: "provider", annexIiiArea: "employment" });
		const deployedOnly = euSystem({ riskClass: "high_risk", systemRole: "deployer" });
		expect(deriveApplicability(profile({ roles: ["provider", "deployer"] }), [provided])["Art.9"].applicable).toBe(true);
		expect(deriveApplicability(profile({ roles: ["provider", "deployer"] }), [deployedOnly])["Art.9"].applicable).toBe(false);
		expect(deriveApplicability(profile({ roles: ["provider", "deployer"] }), [deployedOnly])["Art.26"].applicable).toBe(true);
		expect(deriveApplicability(profile({ roles: ["provider"] }), [provided])["Art.49"].applicable).toBe(true);
		expect(deriveApplicability(profile({ roles: ["provider"] }), [provided])["Art.22"].applicable).toBe(false);
		expect(deriveApplicability(profile({ roles: ["provider"], outsideEu: true }), [provided])["Art.22"].applicable).toBe(true);
	});

	it("asks for a FRIA from a public body, or for credit and insurance systems, but not for critical infrastructure", () => {
		const annexIii = euSystem({ riskClass: "high_risk", systemRole: "deployer", annexIiiArea: "employment" });
		expect(deriveOne(OBLIGATIONS["Art.27"], profile(), [annexIii]).applicable).toBe(false);
		expect(deriveOne(OBLIGATIONS["Art.27"], profile({ publicBody: true }), [annexIii]).applicable).toBe(true);
		expect(deriveOne(OBLIGATIONS["Art.27"], profile(), [{ ...annexIii, annexIiiArea: "essential_services", creditOrInsurance: true }]).applicable).toBe(true);
		expect(deriveOne(OBLIGATIONS["Art.27"], profile({ publicBody: true }), [{ ...annexIii, annexIiiArea: "critical_infrastructure" }]).applicable).toBe(false);
		expect(deriveOne(OBLIGATIONS["Art.86"], profile(), [annexIii]).applicable).toBe(true);
	});

	it("registers an Annex III system the provider concluded is not high-risk (Art. 6(3), 49(2))", () => {
		const derogated = euSystem({ riskClass: "minimal", systemRole: "provider", annexIiiArea: "education", rationale: "narrow procedural task" });
		expect(deriveOne(OBLIGATIONS["Art.49"], profile({ roles: ["provider"] }), [derogated]).applicable).toBe(true);
	});

	it("applies Art. 50 for a system with a transparency trigger, and Chapter V by the profile", () => {
		expect(deriveOne(OBLIGATIONS["Art.50"], profile(), [euSystem({ transparency: { interacts: true } })]).applicable).toBe(true);
		expect(deriveOne(OBLIGATIONS["Art.50"], profile(), [euSystem()]).applicable).toBe(false);
		expect(deriveOne(OBLIGATIONS["Art.53"], profile({ roles: ["gpai_provider"] }), []).applicable).toBe(true);
		expect(deriveOne(OBLIGATIONS["Art.55"], profile({ roles: ["gpai_provider"] }), []).applicable).toBe(false);
		expect(deriveOne(OBLIGATIONS["Art.55"], profile({ roles: ["gpai_provider"], gpaiSystemicRisk: true }), []).applicable).toBe(true);
	});
});

describe("evaluating the pack", () => {
	it("meets every Article when every record is in order", () => {
		const eu = evaluateFramework(euAiActPack, goodEvidence());
		expect(eu.controls.filter((c) => c.status !== "met").map((c) => [c.controlId, c.status, c.checks.filter((k) => k.status !== "met" && k.status !== "not_applicable").map((k) => k.id)])).toEqual([]);
	});

	it("takes a derived not applicable for an undecided Article, with the reason, and never overrides a person's decision", () => {
		const evidence = {
			...goodEvidence(),
			soa: { eu_ai_act: {} },
			derivedApplicability: { eu_ai_act: { "Art.55": { applicable: false, reason: "No model with systemic risk." }, "Art.53": { applicable: false, reason: "Not a GPAI provider." } } },
		};
		evidence.soa.eu_ai_act = { "Art.53": { ...goodEvidence().soa!.eu_ai_act!["Art.53"] } } as never;
		const eu = evaluateFramework(euAiActPack, evidence);
		const art55 = eu.controls.find((c) => c.controlId === "Art.55")!;
		expect(art55.status).toBe("not_applicable");
		expect(art55.checks[0]).toEqual(expect.objectContaining({ id: "soa.attestation", status: "not_applicable", reason: expect.stringContaining("No model with systemic risk.") }));
		expect(art55.derived).toEqual({ applicable: false, reason: "No model with systemic risk." });
		// Recorded as applicable: the person's decision stands.
		expect(eu.controls.find((c) => c.controlId === "Art.53")!.status).toBe("met");
		// Undecided and not ruled out: waits for a decision.
		expect(eu.controls.find((c) => c.controlId === "Art.4")!.status).toBe("no_evidence");
	});

	it("never derives over entries that could not be read", () => {
		const evidence = { ...goodEvidence(), soa: null, derivedApplicability: { eu_ai_act: { "Art.55": { applicable: false, reason: "x" } } } };
		expect(evaluateFramework(euAiActPack, evidence).controls.find((c) => c.controlId === "Art.55")!.status).toBe("no_evidence");
	});
});

describe("the checks", () => {
	it("are met with every record in order", () => {
		for (const id of ["eu.literacy", "eu.prohibited_screening", "eu.classified", "eu.tech_docs", "eu.fria", "eu.registration", "eu.transparency", "eu.incidents", "logs.retained_six_months"] as const) {
			expect([id, CHECKS[id](goodEvidence()).status]).toEqual([id, "met"]);
		}
	});

	it("Art. 4: a gap below the target share of members", () => {
		expect(CHECKS["eu.literacy"](withEu({ literacy: { members: 10, covered: 8, percent: 80, targetPercent: 90 } })).status).toBe("gap");
		expect(literacyCoverage(["a", "b", "c"], [{ userId: "a", completedAt: new Date(NOW.getTime() - 10 * DAY), expiresAt: null }, { userId: "b", completedAt: new Date(NOW.getTime() - 400 * DAY), expiresAt: null }, { userId: "x", completedAt: NOW, expiresAt: null }], NOW)).toEqual({
			members: 3,
			covered: 1,
			percent: 33,
			targetPercent: 90,
		});
	});

	it("Art. 5: a gap for a prohibited system in use or a flagged request approved", () => {
		const gap = CHECKS["eu.prohibited_screening"](withEu({ systems: [euSystem({ riskClass: "prohibited", assetName: "face-scraper" })] }));
		expect(gap.status).toBe("gap");
		expect(gap.reason).toContain("face-scraper");
		expect(CHECKS["eu.prohibited_screening"](withEu({ screening: { windowRequests: 1, windowScreened: 1, flagged: 1, flaggedApproved: 1 } })).status).toBe("gap");
		expect(CHECKS["eu.prohibited_screening"](withEu({ screening: { windowRequests: 3, windowScreened: 2, flagged: 0, flaggedApproved: 0 } })).status).toBe("no_evidence");
	});

	it("Art. 6: a gap while any system is unclassified", () => {
		expect(CHECKS["eu.classified"](withEu({ systems: [euSystem({ riskClass: "unclassified" })] })).status).toBe("gap");
		expect(CHECKS["eu.classified"](withEu({ systems: [] })).status).toBe("no_evidence");
	});

	it("Art. 11: a gap while a high-risk system it provides lacks an Annex IV item; not applicable without one", () => {
		const eu = goodEuEvidence();
		const lacking = eu.systems.map((s) => (s.assetKey === "otel:hiring" ? { ...s, docRefs: {} } : s));
		const gap = CHECKS["eu.tech_docs"](withEu({ systems: lacking }));
		expect(gap.status).toBe("gap");
		expect(gap.counts.missingItems).toBe(19);
		expect(CHECKS["eu.tech_docs"](withEu({ systems: [euSystem()] })).status).toBe("not_applicable");
	});

	it("Art. 27: a gap while a required FRIA is missing or incomplete; no evidence without a profile", () => {
		expect(CHECKS["eu.fria"](withEu({ assessments: {} })).status).toBe("gap");
		expect(CHECKS["eu.fria"](withEu({ assessments: { "gateway:triage": { oversight: true, friaMissing: ["friaNotification"] } } })).status).toBe("gap");
		expect(CHECKS["eu.fria"](withEu({ profile: emptyEuProfile() })).status).toBe("no_evidence");
	});

	it("Art. 49: a gap while a system that needs it has no EU database id", () => {
		const eu = goodEuEvidence();
		expect(CHECKS["eu.registration"](withEu({ systems: eu.systems.map((s) => ({ ...s, euDatabaseId: "" })) })).status).toBe("gap");
	});

	it("Art. 50: a gap while a triggered measure is missing; not applicable when nothing triggers it", () => {
		expect(CHECKS["eu.transparency"](withEu({ systems: [euSystem({ riskClass: "limited", transparency: { synthetic: true } })] })).status).toBe("gap");
		expect(CHECKS["eu.transparency"](withEu({ systems: [euSystem()] })).status).toBe("not_applicable");
		expect(CHECKS["eu.transparency"](withEu({ systems: [euSystem({ riskClass: "unclassified" })] })).status).toBe("no_evidence");
	});

	it("Art. 73: a gap for an overdue or late report; not applicable with none recorded", () => {
		expect(CHECKS["eu.incidents"](withEu({ incidents: { total: 1, open: 1, overdue: 1, lateInWindow: 0, reportedInWindow: 0 } })).status).toBe("gap");
		expect(CHECKS["eu.incidents"](withEu({ incidents: { total: 1, open: 0, overdue: 0, lateInWindow: 1, reportedInWindow: 1 } })).status).toBe("gap");
		expect(CHECKS["eu.incidents"](withEu({ incidents: { total: 0, open: 0, overdue: 0, lateInWindow: 0, reportedInWindow: 0 } })).status).toBe("not_applicable");
	});

	it("Art. 19, 26(6): a gap when traces are kept under six months, met when kept indefinitely", () => {
		const r = (traceRetentionDays: number | null | undefined) => CHECKS["logs.retained_six_months"]({ ...goodEvidence(), retention: { sources: 3, activeHolds: 0, traceRetentionDays } });
		expect(r(30).status).toBe("gap");
		expect(r(30).reason).toMatch(/30 days/);
		expect(r(183).status).toBe("met");
		expect(r(null).status).toBe("met");
		expect(r(undefined).status).toBe("no_evidence");
	});

	it("say no evidence when the records could not be read", () => {
		for (const id of ["eu.literacy", "eu.prohibited_screening", "eu.classified", "eu.tech_docs", "eu.fria", "eu.registration", "eu.transparency", "eu.incidents"] as const) {
			expect([id, CHECKS[id]({ ...goodEvidence(), euAiAct: null }).status]).toEqual([id, "no_evidence"]);
		}
	});
});

describe("the statement", () => {
	it("splits met by what stands behind it, and counts coverage", () => {
		const check = (id: string, status: "met" | "gap" | "no_evidence" | "not_applicable") => ({ id, status }) as never;
		expect(obligationStatus({ status: "met", checks: [check("soa.attestation", "met"), check("eu.literacy", "met")] })).toBe("met");
		expect(obligationStatus({ status: "met", checks: [check("soa.attestation", "met")], attestedOnly: true })).toBe("attested");
		expect(obligationStatus({ status: "gap", checks: [check("soa.attestation", "met"), check("eu.literacy", "gap")] })).toBe("partial");
		expect(obligationStatus({ status: "gap", checks: [check("soa.attestation", "gap")] })).toBe("gap");
		expect(obligationStatus({ status: "no_evidence", checks: [check("soa.attestation", "no_evidence")] })).toBe("no_evidence");
		expect(obligationStatus({ status: "not_applicable", checks: [] })).toBe("not_applicable");
		expect(summariseObligations([{ status: "met" }, { status: "attested" }, { status: "not_applicable" }, { status: "gap" }])).toEqual(
			expect.objectContaining({ total: 4, covered: 3, coveredPercent: 75, met: 1, attested: 1, not_applicable: 1, gap: 1 })
		);
	});

	it("carries every Article with its chapter, the source and the disclaimer", () => {
		const statement = buildStatement(evaluateFramework(euAiActPack, goodEvidence()), goodEuEvidence().profile, NOW.toISOString(), "Evidence, not legal advice.");
		expect(statement.obligations).toHaveLength(33);
		expect(statement.summary.coveredPercent).toBe(100);
		expect(statement.source.eli).toBe("http://data.europa.eu/eli/reg/2024/1689/oj");
		expect(statement.obligations.find((o) => o.controlId === "Art.73")!.chapter).toBe("IX");
	});
});

describe("Annex IV and the FRIA", () => {
	it("observes oversight, testing, cybersecurity and risk management; the rest need a reference", () => {
		const ctx = { oversightAssessed: true, riskAssessed: true, evaluationsRunning: true, redTeamed: false, injectionOn: true };
		const rows = annexIvRows({ docRefs: { "8": "https://docs.example.com/doc" } }, ctx);
		expect(rows).toHaveLength(23);
		expect(rows.filter((r) => r.state === "observed").map((r) => r.item)).toEqual(["2e", "2g", "2h", "5"]);
		expect(rows.find((r) => r.item === "8")!.state).toBe("referenced");
		expect(missingItems(rows)).toHaveLength(18);
		expect(missingItems(annexIvRows({ docRefs: {} }, { ...ctx, oversightAssessed: false }))).toContain("2e");
	});

	// SHIELD: dataset registry — Annex IV 2(d), the data requirements.
	it("observes the data requirements when every dataset linked to the system is approved and complete", () => {
		const ctx = { oversightAssessed: false, riskAssessed: false, evaluationsRunning: false, redTeamed: false, injectionOn: false };
		expect(annexIvRows({ docRefs: {} }, { ...ctx, dataDocumented: true }).find((r) => r.item === "2d")!.state).toBe("observed");
		expect(annexIvRows({ docRefs: {} }, ctx).find((r) => r.item === "2d")!.state).toBe("missing");
		const rows = [
			{ status: "approved" as const, missing: [], systemKeys: ["otel:a"] },
			{ status: "proposed" as const, missing: ["quality" as const], systemKeys: ["otel:b"] },
			{ status: "retired" as const, missing: ["owner" as const], systemKeys: ["otel:a"] },
		];
		expect(dataDocumented(rows, "otel:a")).toBe(true);
		expect(dataDocumented(rows, "otel:b")).toBe(false);
		expect(dataDocumented(rows, "otel:none")).toBe(false);
		expect(dataDocumented([...rows, { status: "approved", missing: ["license"], systemKeys: ["otel:a"] }], "otel:a")).toBe(false);
	});

	it("lists the Art. 27(1)(a)–(f) elements and the notification still missing", () => {
		const complete = { context: "Loan desk", friaUsage: "Daily", affectedGroups: ["customers"], harms: [{}], fundamentalRights: ["non_discrimination"], oversight: "human_in_the_loop", friaGovernance: "Complaints desk", friaNotification: "2026-10-01 MSA-12" };
		expect(friaMissing(complete)).toEqual([]);
		expect(friaMissing({ ...complete, friaUsage: "", oversight: null, friaNotification: " " })).toEqual(["friaUsage", "oversight", "friaNotification"]);
	});
});

describe("reading bodies", () => {
	it("reads the profile, refusing unknown roles and systemic risk without a GPAI role", () => {
		expect(parseProfile({ roles: ["deployer", "provider", "deployer"] })).toEqual([null, { roles: ["provider", "deployer"], publicBody: false, outsideEu: false, gpaiSystemicRisk: false }]);
		expect(parseProfile({ roles: ["admin"] })[0]).toEqual(expect.any(String));
		expect(parseProfile({ roles: [], gpaiSystemicRisk: true })[0]).toEqual(expect.any(String));
		expect(parseProfile([])[0]).toEqual(expect.any(String));
	});

	it("reads a system change and checks it as a whole", () => {
		expect(parseSystemChange({ assetKey: "bad key" })[0]).toEqual(expect.any(String));
		expect(parseSystemChange({ assetKey: "otel:support" })[0]).toEqual(expect.any(String));
		expect(parseSystemChange({ assetKey: "otel:support", riskClass: "extreme" })[0]).toEqual(expect.any(String));
		expect(parseSystemChange({ assetKey: "otel:support", docRefs: { "99": "x" } })[0]).toEqual(expect.any(String));
		expect(parseSystemChange({ assetKey: "otel:support", riskClass: "high_risk", annexIiiArea: "" })[1]?.patch).toEqual({ riskClass: "high_risk", annexIiiArea: null });
		expect(systemRefusal({ riskClass: "minimal", annexIiiArea: "employment", creditOrInsurance: false, rationale: "" })).toEqual(expect.any(String));
		expect(systemRefusal({ riskClass: "minimal", annexIiiArea: "employment", creditOrInsurance: false, rationale: "Art. 6(3)(a)" })).toBeNull();
		expect(systemRefusal({ riskClass: "high_risk", annexIiiArea: "employment", creditOrInsurance: true, rationale: "" })).toEqual(expect.any(String));
	});

	it("needs every Art. 5 practice answered", () => {
		const clear = { manipulation: false, exploiting_vulnerabilities: false, social_scoring: false, crime_prediction: false, facial_scraping: false, emotion_workplace_education: false, biometric_categorisation: false, realtime_remote_biometric_id: false };
		expect(parseScreening(clear)[1]?.flagged).toEqual([]);
		expect(parseScreening({ ...clear, realtime_remote_biometric_id: true })[1]?.flagged).toEqual(["realtime_remote_biometric_id"]);
		expect(parseScreening({ ...clear, manipulation: undefined })[0]).toEqual(expect.any(String));
		expect(parseScreening(null)[0]).toEqual(expect.any(String));
	});

	it("reads an incident and refuses report dates before awareness", () => {
		expect(parseIncidentCreate({ assetKey: "otel:support", title: "x", category: "health", awareAt: "2023-01-01" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseIncidentCreate({ assetKey: "otel:support", title: "x", category: "health", awareAt: "2026-09-29T10:00:00Z" }, NOW)[1]).toEqual(expect.objectContaining({ category: "health", reporterRole: "deployer", widespread: false }));
		const aware = new Date("2026-09-20T00:00:00Z");
		expect(incidentRefusal({ awareAt: aware, status: "reported", initialReportAt: null, reportSentAt: null, providerInformedAt: null })).toEqual(expect.any(String));
		expect(incidentRefusal({ awareAt: aware, status: "open", initialReportAt: new Date("2026-09-10T00:00:00Z"), reportSentAt: null, providerInformedAt: null })).toEqual(expect.any(String));
		expect(incidentRefusal({ awareAt: aware, status: "reported", initialReportAt: null, reportSentAt: new Date("2026-09-25T00:00:00Z"), providerInformedAt: null })).toBeNull();
	});

	it("reads a literacy CSV with quoted fields, listing bad rows by line number only", () => {
		const [err, csv] = parseLiteracyCsv({ csv: '﻿Email,Course,Completed_At,Kind\r\nana@acme.test,"AI basics, part 1",2026-09-01,acknowledgement\r\nbad,AI basics,2026-09-01,\r\nbo@acme.test,AI basics,2099-01-01,\r\n' }, NOW);
		expect(err).toBeNull();
		expect(csv!.rows).toEqual([{ line: 2, email: "ana@acme.test", row: expect.objectContaining({ course: "AI basics, part 1", kind: "acknowledgement" }) }]);
		expect(csv!.rejected.map((r) => r.line)).toEqual([3, 4]);
		expect(parseLiteracyCsv({ csv: "name\nx" }, NOW)[0]).toEqual(expect.any(String));
	});
});
