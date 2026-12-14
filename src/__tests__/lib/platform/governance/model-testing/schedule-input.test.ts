/**
 * @jest-environment node
 *
 * SHIELD: model testing — the pure rules: when a system is next due (cadence
 * and material changes), what a request may carry (every register's fields,
 * the aggregates the tests are recomputed from, the complaint reference that
 * cannot hold a name or an email), the sign-off with its separation of
 * duties, and the exports.
 */
import { parseCadence, parseChange, parseComplaintImport, parseCreate, parseFields, isExternalRef } from "@/lib/platform/governance/model-testing/input";
import { addMonths, resolves, scheduleFor, type ScheduleChange, type ScheduleValidation } from "@/lib/platform/governance/model-testing/schedule";
import { applyStep, maySignOff, missingFields } from "@/lib/platform/governance/model-testing/workflow";
import { registerCsv, registerJson } from "@/lib/platform/governance/model-testing/export";
import { isDay, type ValidationFields, type ValidationView } from "@/lib/platform/governance/model-testing/types";

const NOW = new Date("2026-10-28T12:00:00.000Z");
const cadence = { months: 12, revalidateDays: 30, custom: false };
const v = (id: string, validatedOn: string, extra: Partial<ScheduleValidation> = {}): ScheduleValidation => ({ id, validatedOn, kind: "periodic", status: "signed_off", decision: "no_action", ...extra });
const c = (id: string, changedOn: string, revalidateBy: string, resolvedAt: string | null = null): ScheduleChange => ({ id, changedOn, revalidateBy, resolvedAt });

describe("schedule", () => {
	it("adds calendar months, keeping the end of a month", () => {
		expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
		expect(addMonths("2025-10-15", 12)).toBe("2026-10-15");
		expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
	});

	it("is never validated without a signed-off validation; drafts do not count", () => {
		const s = scheduleFor([v("a", "2026-01-01", { status: "draft" })], [], cadence, NOW);
		expect(s).toEqual(expect.objectContaining({ state: "never", lastValidated: null, nextDue: null, dueReason: null }));
	});

	it("is due a cadence after the last signed-off validation", () => {
		const s = scheduleFor([v("a", "2025-06-01"), v("b", "2026-03-01", { decision: "change_controls" })], [], cadence, NOW);
		expect(s).toEqual(expect.objectContaining({ lastValidated: "2026-03-01", lastValidationId: "b", lastDecision: "change_controls", nextDue: "2027-03-01", dueReason: "cadence", state: "current" }));
		expect(scheduleFor([v("a", "2025-11-15")], [], cadence, NOW).state).toBe("due_soon");
		expect(scheduleFor([v("a", "2025-09-01")], [], cadence, NOW).state).toBe("overdue");
		expect(scheduleFor([v("a", "2026-09-01")], [], { ...cadence, months: 1 }, NOW).state).toBe("overdue");
	});

	it("brings the due date forward to an open material change's revalidate-by", () => {
		const s = scheduleFor([v("a", "2026-03-01")], [c("x", "2026-10-01", "2026-10-31")], cadence, NOW);
		expect(s).toEqual(expect.objectContaining({ nextDue: "2026-10-31", dueReason: "material_change", openChanges: 1, state: "due_soon" }));
		expect(scheduleFor([v("a", "2026-03-01")], [c("x", "2026-09-01", "2026-10-01")], cadence, NOW).state).toBe("overdue");
		// Never validated, with a change past due: overdue.
		expect(scheduleFor([], [c("x", "2026-09-01", "2026-10-01")], cadence, NOW).state).toBe("overdue");
	});

	it("counts a change resolved by a signed-off validation after a material change dated on or after it", () => {
		const after = v("b", "2026-10-05", { kind: "material_change" });
		expect(resolves(after, { changedOn: "2026-10-01" })).toBe(true);
		expect(resolves(after, { changedOn: "2026-10-06" })).toBe(false);
		expect(resolves({ ...after, kind: "periodic" }, { changedOn: "2026-10-01" })).toBe(false);
		expect(resolves({ ...after, status: "in_review" }, { changedOn: "2026-10-01" })).toBe(false);
		const s = scheduleFor([v("a", "2026-03-01"), after], [c("x", "2026-10-01", "2026-10-31"), c("y", "2026-01-01", "2026-02-01", "2026-02-01T00:00:00.000Z")], cadence, NOW);
		expect(s).toEqual(expect.objectContaining({ openChanges: 0, nextDue: "2027-10-05", dueReason: "cadence" }));
	});
});

describe("input", () => {
	it("checks calendar days", () => {
		expect(isDay("2026-02-28")).toBe(true);
		expect(isDay("2026-02-30")).toBe(false);
		expect(isDay("28/02/2026")).toBe(false);
	});

	it("requires a validation's date, type and method, and an asset key", () => {
		expect(parseCreate("validations", { assetKey: "otel:pricing", validatedOn: "2026-10-01", kind: "periodic" })[0]).toMatch(/Validation method is required/);
		expect(parseCreate("validations", { validatedOn: "2026-10-01", kind: "periodic", method: "internal" })[0]).toBeTruthy();
		expect(parseCreate("validations", { assetKey: "otel:pricing", validatedOn: "2026-10-01", kind: "sometimes", method: "internal" })[0]).toMatch(/Type is not valid/);
		const [err, input] = parseCreate("validations", {
			assetKey: "model:pricing-glm-v3",
			validatedOn: "2026-10-01",
			kind: "pre_deployment",
			method: "both",
			scope: ["unfair_discrimination", "accuracy", "accuracy"],
			performedBy: "  Model risk team  ",
			id: "cattackerchosenid000001",
			databaseConfigId: "cfg_other",
			status: "signed_off",
		});
		expect(err).toBeNull();
		expect(input!.fields).toEqual({ validatedOn: "2026-10-01", kind: "pre_deployment", method: "both", scope: ["accuracy", "unfair_discrimination"], performedBy: "Model risk team" });
	});

	it("recomputes the discrimination measures from the aggregates and refuses rows of data", () => {
		const groups = [
			{ group: "A", n: 100, favourable: 60 },
			{ group: "B", n: 100, favourable: 40 },
		];
		const [err, fields] = parseFields("validations", { discrimination: { groupColumn: "region", outcomeColumn: "approved", groups, result: { flagged: [] } } }, true);
		expect(err).toBeNull();
		const record = fields!.discrimination as any;
		expect(record.result.flagged).toEqual(["B"]);
		expect(record.result.groups[1].air).toBeCloseTo(0.6667, 4);
		expect(record.rows).toBe(200);
		// favourable above n, a duplicate group, too many groups, or not aggregates at all.
		for (const bad of [
			{ groupColumn: "g", outcomeColumn: "o", groups: [{ group: "A", n: 1, favourable: 2 }] },
			{ groupColumn: "g", outcomeColumn: "o", groups: [{ group: "A", n: 1, favourable: 1 }, { group: "A", n: 1, favourable: 1 }] },
			{ groupColumn: "g", outcomeColumn: "o", groups: Array.from({ length: 51 }, (_, i) => ({ group: `g${i}`, n: 1, favourable: 0 })) },
			{ groupColumn: "g", outcomeColumn: "o", groups: [] },
			{ rows: [{ name: "Ana", outcome: 1 }] },
		]) {
			expect(parseFields("validations", { discrimination: bad }, true)[0]).toMatch(/not valid/);
		}
		expect(parseFields("validations", { discrimination: null }, true)[1]).toEqual({ discrimination: null });
	});

	it("reads the proxy analysis and attachments by reference", () => {
		const [err, fields] = parseFields("validations", { proxy: { variables: ["zip", " zip ", "vehicle age"], method: "Correlation with protected class", findings: "zip correlates", action: "removed zip" }, attachments: [{ name: "Validation report", location: "sharepoint://mrm/2026" }] }, true);
		expect(err).toBeNull();
		expect(fields!.proxy).toEqual({ variables: ["zip", "vehicle age"], method: "Correlation with protected class", findings: "zip correlates", action: "removed zip" });
		expect(fields!.attachments).toEqual([{ name: "Validation report", location: "sharepoint://mrm/2026" }]);
		expect(parseFields("validations", { attachments: [{ name: "", location: "x" }] }, true)[0]).toMatch(/not valid/);
		expect(parseFields("validations", { findingIds: ["not an id"] }, true)[0]).toMatch(/not valid/);
	});

	it("computes a drift measurement's index and level from the bins sent", () => {
		const [err, input] = parseCreate("monitoring", { assetKey: "otel:pricing", measuredOn: "2026-10-01", variable: "score", expected: [25, 25, 50], actual: [20, 30, 50], value: 99, level: "stable" });
		expect(err).toBeNull();
		expect(input!.drift!.value).toBeCloseTo(0.0203, 4);
		expect(input!.drift!.level).toBe("stable");
		expect(parseCreate("monitoring", { assetKey: "otel:pricing", measuredOn: "2026-10-01", variable: "score", expected: [1], actual: [1] })[0]).toMatch(/two distributions/);
		expect(parseCreate("monitoring", { assetKey: "otel:pricing", measuredOn: "2026-10-01", variable: "score", expected: [1, 2], actual: [1, 2], warnAt: 0.3, actAt: 0.2 })[0]).toMatch(/not valid/);
	});

	it("keeps dates in order", () => {
		expect(parseCreate("regulatory-actions", { assetKey: "otel:x", actionType: "consent_order", jurisdiction: "CO", openedOn: "2026-05-01", closedOn: "2026-04-01" })[0]).toMatch(/Closed on is not valid/);
		expect(parseCreate("complaints", { assetKey: "otel:x", externalRef: "C-1", receivedOn: "2026-05-01", category: "claims", resolvedOn: "2026-04-01" })[0]).toMatch(/Resolved on/);
	});

	it("takes a complaint reference that cannot be a name or an email", () => {
		expect(isExternalRef("CMP-2026-00042")).toBe(true);
		expect(isExternalRef("zendesk:48812")).toBe(true);
		expect(isExternalRef("ana@example.com")).toBe(false);
		expect(isExternalRef("Ana Lima")).toBe(false);
		expect(isExternalRef("")).toBe(false);
		const [err, imp] = parseComplaintImport({ assetKey: "otel:x", rows: [{ externalRef: "C-1", receivedOn: "2026-01-02", category: "claims" }] });
		expect(err).toBeNull();
		expect(imp!.rows).toHaveLength(1);
		expect(parseComplaintImport({ assetKey: "otel:x", rows: [{ externalRef: "C-1", receivedOn: "2026-01-02", category: "claims" }, { externalRef: "a b", receivedOn: "2026-01-02", category: "claims" }] })[0]).toMatch(/^Row 2: Complaint reference is not valid/);
		expect(parseComplaintImport({ assetKey: "otel:x", rows: [] })[0]).toMatch(/between 1 and 500/);
	});

	it("reads a change or a step, and the cadence", () => {
		expect(parseChange("compliance-reviews", { notes: "ok" })[1]).toEqual({ action: "update", fields: { notes: "ok" } });
		expect(parseChange("compliance-reviews", {})[0]).toMatch(/Nothing to change/);
		expect(parseChange("validations", { action: "sign_off", notes: " fine " })[1]).toEqual({ action: "sign_off", notes: "fine" });
		expect(parseChange("monitoring", { action: "sign_off" })[0]).toMatch(/not one this record has/);
		expect(parseChange("validations", { action: "approve" })[0]).toMatch(/not one this record has/);
		expect(parseCadence({ months: 6 })[1]).toEqual({ assetKey: "*", months: 6, revalidateDays: null, clear: false });
		expect(parseCadence({ assetKey: "otel:x", clear: true })[1]).toEqual(expect.objectContaining({ clear: true }));
		expect(parseCadence({ clear: true })[0]).toBeTruthy();
		expect(parseCadence({ months: 0 })[0]).toBeTruthy();
		expect(parseCadence({ months: 61 })[0]).toBeTruthy();
		expect(parseCadence({ assetKey: "nope", months: 6 })[0]).toBeTruthy();
	});
});

const FIELDS: ValidationFields = {
	validatedOn: "2026-10-01",
	kind: "periodic",
	method: "internal",
	performedBy: "Model risk",
	independent: true,
	scope: ["accuracy"],
	scopeOther: "",
	methodology: "",
	results: "Within tolerance",
	materialDifferences: false,
	materialDifferencesNotes: "",
	decision: "no_action",
	decisionNotes: "",
	findingIds: [],
	attachments: [],
	discrimination: null,
	proxy: null,
};

describe("sign-off", () => {
	it("needs the test described before it is submitted", () => {
		expect(missingFields(FIELDS)).toEqual([]);
		expect(missingFields({ ...FIELDS, results: "", decision: null, scope: ["other", "proxy_analysis"], materialDifferences: true })).toEqual(["scopeOther", "proxy", "results", "materialDifferencesNotes", "decision"]);
	});

	it("moves draft → in review → signed off, never signed off by whoever created or submitted it", () => {
		const draft = { status: "draft" as const, createdByUserId: "ana", submittedByUserId: null, fields: FIELDS };
		const [, submitted] = applyStep(draft, "submit", "ana", NOW);
		expect(submitted!.to).toBe("in_review");
		const inReview = { ...draft, status: "in_review" as const, submittedByUserId: "ben" };
		expect(applyStep(inReview, "sign_off", "ana", NOW)[0]!.status).toBe(403);
		expect(applyStep(inReview, "sign_off", "ben", NOW)[0]!.status).toBe(403);
		expect(maySignOff(inReview, "cleo")).toBe(true);
		const [, signed] = applyStep(inReview, "sign_off", "cleo", NOW, "ok");
		expect(signed!.patch).toEqual(expect.objectContaining({ status: "signed_off", signedOffByUserId: "cleo", signOffNotes: "ok" }));
		expect(applyStep({ ...inReview, status: "signed_off" }, "return", "cleo", NOW)[0]!.status).toBe(409);
		expect(applyStep(draft, "sign_off", "cleo", NOW)[0]!.status).toBe(409);
		expect(applyStep({ ...draft, fields: { ...FIELDS, results: "" } }, "submit", "ana", NOW)[0]!.status).toBe(400);
	});
});

describe("export", () => {
	const view: ValidationView = {
		...FIELDS,
		id: "cval000000000000000001",
		assetKey: "model:pricing-glm-v3",
		assetName: "Pricing GLM",
		status: "signed_off",
		createdByUserId: "ana",
		submittedByUserId: "ana",
		submittedAt: "2026-10-02T00:00:00.000Z",
		signedOffByUserId: "cleo",
		signedOffAt: "2026-10-03T00:00:00.000Z",
		signOffNotes: "",
		createdAt: "2026-10-01T00:00:00.000Z",
		updatedAt: "2026-10-03T00:00:00.000Z",
		results: "=HYPERLINK(\"x\")",
	};
	it("writes one CSV row per record with headers, neutralising formulas", () => {
		const csv = registerCsv("validations", [view]);
		const [header, row] = csv.replace(/^﻿/, "").trim().split("\r\n");
		expect(header.split(",")[0]).toBe("id");
		expect(header.split(",").length).toBe(31);
		expect(row).toContain("'=HYPERLINK");
		expect(row).toContain("model:pricing-glm-v3");
	});
	it("writes JSON with every record in full", () => {
		const json = JSON.parse(registerJson("validations", [view], NOW, "model:pricing-glm-v3"));
		expect(json).toEqual(expect.objectContaining({ schemaVersion: 1, register: "validations", assetKey: "model:pricing-glm-v3" }));
		expect(json.records[0].signedOffByUserId).toBe("cleo");
	});
});
