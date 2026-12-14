/** @jest-environment node */
// SHIELD: trust center — the catalog's honesty and visibility rules.
import getMessage from "@/constants/messages";
import {
	COMPLIANCE_ITEMS,
	COMPLIANCE_STATUSES,
	DRAFT_BANNER,
	SUBPROCESSORS,
	TRUST_POLICIES,
	isAccessRequestId,
	isDraftText,
	parseAccessRequestReview,
	parseComplianceUpdate,
	parsePolicyUpdate,
	policyVisibility,
} from "@/lib/trust/catalog";
import { TRUST_POLICY_TEXTS } from "@/lib/trust/policy-texts";

const m = getMessage();
const policy = TRUST_POLICIES[0]!;
const APPROVED_TEXT = "# Information Security Policy\n\nApproved text.";

describe("defaults", () => {
	it("claims no certification: nothing defaults to achieved", () => {
		expect(COMPLIANCE_ITEMS.map((i) => i.defaultStatus)).not.toContain("achieved");
		expect(COMPLIANCE_ITEMS.find((i) => i.key === "iso_42001")?.defaultStatus).toBe("readiness");
	});

	it("approves no policy, and every policy's text is a draft with the banner", () => {
		expect(TRUST_POLICIES).toHaveLength(15);
		for (const p of TRUST_POLICIES) {
			expect([p.slug, p.approved]).toEqual([p.slug, false]);
			const text = TRUST_POLICY_TEXTS[p.file];
			expect([p.file, typeof text]).toEqual([p.file, "string"]);
			expect([p.file, text!.includes(DRAFT_BANNER)]).toEqual([p.file, true]);
			expect(policyVisibility(p, null, text)).toBe("coming_soon");
		}
	});

	it("has a message for every compliance item, status, policy and subprocessor", () => {
		for (const item of COMPLIANCE_ITEMS) {
			expect(m.TRUST_COMPLIANCE_NAMES[item.key]).toBeTruthy();
			expect(m.TRUST_COMPLIANCE_DESCRIPTIONS[item.key]).toBeTruthy();
		}
		for (const s of COMPLIANCE_STATUSES) expect(m.TRUST_COMPLIANCE_STATUS_LABELS[s]).toBeTruthy();
		for (const p of TRUST_POLICIES) expect(m.TRUST_POLICY_TITLES[p.slug]).toBeTruthy();
		for (const s of SUBPROCESSORS) {
			expect(m.TRUST_SUBPROCESSORS[s.id]?.name).toBeTruthy();
			expect(s.website).toMatch(/^https:\/\//);
		}
	});

	it("names the security contact SECURITY.md lists", () => {
		const fs = require("fs");
		const path = require("path");
		const security = fs.readFileSync(path.join(__dirname, "..", "..", "..", "..", "..", "..", "SECURITY.md"), "utf8");
		expect(m.TRUST_SECURITY_EMAIL).toBe("security@shield360.ai");
		expect(security).toContain(`mailto:${m.TRUST_SECURITY_EMAIL}`);
		expect(security).not.toContain("developers@shield360.ai");
	});

	it("names the same security contact in every policy draft that names one, and the FAQ", () => {
		for (const p of TRUST_POLICIES) expect([p.file, TRUST_POLICY_TEXTS[p.file]!.includes("developers@shield360.ai")]).toEqual([p.file, false]);
		expect(Object.values(TRUST_POLICY_TEXTS).filter((t) => t.includes(m.TRUST_SECURITY_EMAIL)).length).toBeGreaterThanOrEqual(4);
		expect(m.TRUST_FAQ.some((f) => f.a.includes(m.TRUST_SECURITY_EMAIL))).toBe(true);
	});
});

describe("policyVisibility", () => {
	it("publishes only an approved policy whose text is no longer a draft", () => {
		expect(policyVisibility(policy, { approved: true, access: "public" }, APPROVED_TEXT)).toBe("public");
		expect(policyVisibility(policy, { approved: true, access: "request" }, APPROVED_TEXT)).toBe("request");
		expect(policyVisibility(policy, { approved: false, access: "public" }, APPROVED_TEXT)).toBe("coming_soon");
		// Approved in the database, but the text still says draft: never shown.
		expect(policyVisibility(policy, { approved: true, access: "public" }, `> ${DRAFT_BANNER}\n`)).toBe("coming_soon");
		expect(policyVisibility(policy, { approved: true, access: "public" }, undefined)).toBe("coming_soon");
	});

	it("falls back to the catalog's access for an unknown saved value", () => {
		expect(policyVisibility(policy, { approved: true, access: "everyone" }, APPROVED_TEXT)).toBe(policy.defaultAccess);
	});

	it("treats missing text as a draft", () => {
		expect(isDraftText(undefined)).toBe(true);
		expect(isDraftText("")).toBe(true);
		expect(isDraftText(APPROVED_TEXT)).toBe(false);
	});
});

describe("admin input", () => {
	it("checks a compliance update, and an achieved status names its report", () => {
		expect(parseComplianceUpdate({ key: "soc2_type1", status: "planned" })).toEqual({ ok: true, value: { key: "soc2_type1", status: "planned", note: "" } });
		expect(parseComplianceUpdate({ key: "soc2_type1", status: "achieved", note: "" })).toEqual({ ok: false, reason: "note-required" });
		expect(parseComplianceUpdate({ key: "soc2_type1", status: "achieved", note: "Report by Example CPA, 2027-03-01" }).ok).toBe(true);
		expect(parseComplianceUpdate({ key: "pci", status: "planned" }).ok).toBe(false);
		expect(parseComplianceUpdate({ key: "soc2_type1", status: "certified" }).ok).toBe(false);
		expect(parseComplianceUpdate({ key: "soc2_type1", status: "planned", note: "x".repeat(281) }).ok).toBe(false);
		expect(parseComplianceUpdate([]).ok).toBe(false);
	});

	it("checks a policy update", () => {
		expect(parsePolicyUpdate({ slug: "cryptography", approved: true, access: "request" })).toEqual({ slug: "cryptography", approved: true, access: "request" });
		expect(parsePolicyUpdate({ slug: "nope", approved: true, access: "request" })).toBeNull();
		expect(parsePolicyUpdate({ slug: "cryptography", approved: "yes", access: "request" })).toBeNull();
		expect(parsePolicyUpdate({ slug: "cryptography", approved: true, access: "anyone" })).toBeNull();
	});

	it("checks a review and a request id", () => {
		expect(parseAccessRequestReview({ status: "approved" })).toBe("approved");
		expect(parseAccessRequestReview({ status: "deleted" })).toBeNull();
		expect(isAccessRequestId("clx1abcdefghijklmnopqrst")).toBe(true);
		expect(isAccessRequestId("../etc")).toBe(false);
		expect(isAccessRequestId("x")).toBe(false);
	});
});
