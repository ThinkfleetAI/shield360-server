/**
 * @jest-environment node
 *
 * SHIELD: operator console — the pure rules: who counts as staff and admin,
 * which sign-ins proved a second factor, how a relay summary becomes queue
 * items with SLA clocks and in what order staff work them, what staff may
 * send back for each tier, the monthly report built from relayed counts, and
 * (read from the source) that the console never reads a customer's tables.
 */
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { signInUsedMfa } from "@/lib/ops/mfa";
import { staffStanding } from "@/lib/ops/staff";
import { itemsFromSummary, queueOrder, queueSeverity, type QueueRow } from "@/lib/ops/queue";
import { outboundBody } from "@/lib/ops/outbound";
import { opsReportData } from "@/lib/ops/report";
import { relayHealth, scoresOf, parseCustomerInput } from "@/lib/ops/customers";
import { buildManagedReportModel } from "@/lib/reports/managed/managed-report";

const NOW = new Date("2026-12-01T12:00:00.000Z");

describe("staff", () => {
	const env = { SHIELD360_OPS_ADMINS: "boss@shield360.ai" };
	it("is the provider's own domains only, exactly", () => {
		expect(staffStanding("ana@shield360.ai", env)).toEqual({ staff: true, admin: false });
		expect(staffStanding("BOSS@shield360.ai", env)).toEqual({ staff: true, admin: true });
		expect(staffStanding("eve@shield360.ai.evil.com", env).staff).toBe(false);
		expect(staffStanding("eve@customer.com", env).staff).toBe(false);
		expect(staffStanding(null, env).staff).toBe(false);
	});
	it("narrows to the allow-list when one is set", () => {
		expect(staffStanding("ana@shield360.ai", { SHIELD360_OPS_STAFF: "bo@shield360.ai" }).staff).toBe(false);
		expect(staffStanding("bo@shield360.ai", { SHIELD360_OPS_STAFF: "bo@shield360.ai" }).staff).toBe(true);
	});
});

describe("second factor", () => {
	it("counts an OIDC sign-in whose amr names a second factor, or a listed acr", () => {
		expect(signInUsedMfa("sso", { amr: ["pwd", "otp"] }, {})).toBe(true);
		expect(signInUsedMfa("sso", { amr: ["hwk"] }, {})).toBe(true);
		expect(signInUsedMfa("sso", { amr: "mfa" }, {})).toBe(true);
		expect(signInUsedMfa("sso", { acr: "urn:example:mfa" }, { SHIELD360_OPS_MFA_ACR: "urn:example:mfa" })).toBe(true);
	});
	it("never counts a password, another provider, or a bare sign-in", () => {
		expect(signInUsedMfa("sso", { amr: ["pwd"] }, {})).toBe(false);
		expect(signInUsedMfa("sso", {}, {})).toBe(false);
		expect(signInUsedMfa("login", { amr: ["otp"] }, {})).toBe(false);
		expect(signInUsedMfa("google", { amr: ["otp"] }, {})).toBe(false);
		expect(signInUsedMfa("base316", {}, { SHIELD360_OPS_TRUST_IDP_MFA: "1" })).toBe(false);
		expect(signInUsedMfa("saml", {}, {})).toBe(false);
	});
	it("trusts the provider's own identity provider only when told to", () => {
		expect(signInUsedMfa("sso", {}, { SHIELD360_OPS_TRUST_IDP_MFA: "1" })).toBe(true);
		expect(signInUsedMfa("saml", {}, { SHIELD360_OPS_TRUST_IDP_MFA: "1" })).toBe(true);
	});
});

describe("queue items", () => {
	const summary = {
		grant: { tier: "guard_plus", timezone: "UTC", responseTargets: { critical: { minutes: 30, businessHours: false }, high: { minutes: 240, businessHours: false }, medium: null, low: null } },
		alerts: [
			{ id: "al_1", severity: "critical", status: "firing", firedAt: "2026-12-01T11:00:00.000Z" },
			{ id: "al_2", severity: "warning", status: "resolved", firedAt: "2026-12-01T10:00:00.000Z" },
			{ id: "bad" },
		],
		incidents: [{ id: "c1", severity: "high", status: "investigating", createdAt: "2026-12-01T09:00:00.000Z" }],
		findings: [
			{ id: "f1", severity: "high", status: "open", createdAt: "2026-12-01T08:00:00.000Z", dueAt: "2026-12-01T12:00:00.000Z" },
			{ id: "f2", severity: "high", status: "open", createdAt: "2026-12-01T08:00:00.000Z", dueAt: "2026-12-01T12:00:00.000Z", firstResponseAt: "2026-12-01T08:30:00.000Z" },
		],
		actions: [{ id: "a1", kind: "block_address", status: "pending", createdAt: "2026-12-01T10:00:00.000Z", expiresAt: "2026-12-04T10:00:00.000Z" }],
	};

	it("opens what is open, with the grant's response target as the clock", () => {
		const { kinds, items } = itemsFromSummary(summary);
		expect(kinds).toEqual(["alert", "incident", "finding", "action"]);
		const by = (ref: string) => items.find((i) => i.ref === ref)!;
		expect(by("al_1")).toMatchObject({ status: "open", severity: "critical", dueAt: new Date("2026-12-01T11:30:00.000Z") });
		expect(by("al_2")).toMatchObject({ status: "closed", severity: "medium", dueAt: null });
		expect(by("c1").dueAt).toEqual(new Date("2026-12-01T13:00:00.000Z"));
		expect(by("f1").dueAt).toEqual(new Date("2026-12-01T12:00:00.000Z"));
		expect(by("f2").dueAt).toBeNull();
		expect(by("a1")).toMatchObject({ status: "open", dueAt: new Date("2026-12-04T10:00:00.000Z") });
		expect(items.find((i) => i.ref === "bad")).toBeUndefined();
	});

	it("leaves out sections the batch did not carry, and has no clock without a grant", () => {
		const { kinds, items } = itemsFromSummary({ alerts: [{ id: "al_1", severity: "critical", status: "firing", firedAt: "2026-12-01T11:00:00.000Z" }] });
		expect(kinds).toEqual(["alert"]);
		expect(items[0].dueAt).toBeNull();
		expect(queueSeverity("warning")).toBe("medium");
		expect(queueSeverity("weird")).toBe("info");
	});

	it("is worked overdue first, then soonest due, then most severe", () => {
		const row = (id: string, due: QueueRow["due"], dueAt: string | null, severity: string): QueueRow =>
			({ id, due, dueAt, severity, openedAt: "2026-12-01T00:00:00.000Z" }) as QueueRow;
		const rows = [row("none-crit", { kind: "none" }, null, "critical"), row("due-later", { kind: "due", minutes: 90 }, "2026-12-01T13:30:00Z", "low"), row("overdue", { kind: "overdue", minutes: 5 }, "2026-12-01T11:55:00Z", "low"), row("due-soon", { kind: "due", minutes: 5 }, "2026-12-01T12:05:00Z", "low")];
		expect([...rows].sort(queueOrder).map((r) => r.id)).toEqual(["overdue", "due-soon", "due-later", "none-crit"]);
	});
});

describe("sending back", () => {
	const playbooks = [{ id: "pb_1", template: "block_address", active: true }, { id: "pb_2", template: "route_waf_block", active: false }];
	const action = { findingId: "f1", kind: "block_address", params: { address: "203.0.113.7" }, reason: "Credential stuffing" };

	it("checks a finding with the customer's own parser", () => {
		expect(outboundBody("finding", { severity: "high", category: "data", title: "T", summary: "S" }, { tier: "watch", playbooks })).toMatchObject({ ok: true });
		expect(outboundBody("finding", { severity: "apocalyptic", category: "data", title: "T", summary: "S" }, { tier: "watch", playbooks })).toEqual({ ok: false, code: "invalid" });
		expect(outboundBody("finding", "nope", { tier: "watch", playbooks })).toEqual({ ok: false, code: "malformed" });
	});

	it("proposes actions only for Guard and up, and triggers playbooks only for Guard+ on an active playbook", () => {
		expect(outboundBody("action", action, { tier: "watch", playbooks })).toEqual({ ok: false, code: "tier" });
		expect(outboundBody("action", action, { tier: null, playbooks })).toEqual({ ok: false, code: "tier" });
		const proposed = outboundBody("action", action, { tier: "guard", playbooks });
		expect(proposed).toEqual({ ok: true, body: { findingId: "f1", kind: "block_address", params: { address: "203.0.113.7" }, reason: "Credential stuffing", impact: null, databaseConfigId: null, durationMinutes: null } });
		const trigger = { playbookId: "pb_1", params: { address: "203.0.113.9" }, reason: "Confirmed" };
		expect(outboundBody("playbook_trigger", trigger, { tier: "guard", playbooks })).toEqual({ ok: false, code: "tier" });
		expect(outboundBody("playbook_trigger", trigger, { tier: "guard_plus", playbooks })).toMatchObject({ ok: true });
		expect(outboundBody("playbook_trigger", { ...trigger, playbookId: "pb_2" }, { tier: "guard_plus", playbooks })).toEqual({ ok: false, code: "playbook" });
	});

	it("needs a finding and a note for a reply", () => {
		expect(outboundBody("reply", { findingId: "f1", note: "On it" }, { tier: "watch", playbooks })).toEqual({ ok: true, body: { findingId: "f1", note: "On it" } });
		expect(outboundBody("reply", { findingId: "f1", note: "" }, { tier: "watch", playbooks })).toEqual({ ok: false, code: "invalid" });
	});
});

describe("customers", () => {
	it("reads a new customer's fields", () => {
		expect(parseCustomerInput({ name: " Acme ", licenseId: "lic_1" })).toEqual({ name: "Acme", licenseId: "lic_1", deploymentId: null });
		expect(parseCustomerInput({ name: "" })).toBeNull();
		expect(parseCustomerInput({ name: "A", deploymentId: "bad id" })).toBeNull();
	});
	it("says how the relay is doing", () => {
		expect(relayHealth(null, NOW)).toBe("waiting");
		expect(relayHealth(new Date(NOW.getTime() - 60_000), NOW)).toBe("healthy");
		expect(relayHealth(new Date(NOW.getTime() - 3_600_000), NOW)).toBe("attention");
		expect(relayHealth(new Date(NOW.getTime() - 86_400_000), NOW)).toBe("disconnected");
	});
	it("scores from the snapshot alone, and never invents what was not sent", () => {
		expect(scoresOf({})).toEqual({ cves: null, sensors: null, findingsMetTarget: null });
		const scores = scoresOf({ cves: [{ open: 3, kev: 1, critical: 1, unprotected: 2, block: 1 }], health: [{ healthy: 4, attention: 1, disconnected: 0 }], findings: [{ dueAt: "2026-12-01T12:00:00Z", firstResponseAt: "2026-12-01T11:00:00Z" }, { dueAt: "2026-12-01T12:00:00Z", firstResponseAt: "2026-12-01T13:00:00Z" }] });
		expect(scores).toEqual({ cves: { open: 3, kev: 1, critical: 1, unprotected: 2, block: 1 }, sensors: { healthy: 4, attention: 1, disconnected: 0, total: 5 }, findingsMetTarget: { met: 1, of: 2 } });
	});
});

describe("monthly report", () => {
	const findings = { open: 2, acknowledged: 1, opened: { critical: 1, high: 2, medium: 0, low: 0, info: 0 }, withTarget: 3, metTarget: 3, overdueNow: 0, medianResponseMinutes: 12, resolved: 1, medianResolveMinutes: 300 };
	it("builds the tier's sections from relayed counts; what was never relayed reads unavailable", () => {
		const data = opsReportData({ name: "Acme", tier: "guard", month: "2026-11", data: { findings, actions: { requested: 1, approved: 1, declined: 0, expired: 0, executed: 1, undone: 0, reverted: 0, failed: 0, playbookRuns: 0 }, attacks: { blocked: 5, challenged: 1, alerted: 0 } }, snapshot: { cves: [{ open: 2, kev: 1, block: 1 }] }, now: NOW, providerName: "Shield360 Managed Services" });
		expect(data.period.start).toEqual(new Date("2026-11-01T00:00:00.000Z"));
		expect(data.posture?.cves).toMatchObject({ open: 2, kev: 1, block: 1 });
		const model = buildManagedReportModel(data);
		const ids = model.sections.map((s) => s.id);
		expect(ids).toEqual(expect.arrayContaining(["summary", "findings", "attacks", "virtual-patching", "top-attackers"]));
		expect(model.sections.find((s) => s.id === "top-attackers")?.table).toBeNull();
		expect(model.sections.find((s) => s.id === "ai-spend-risk")).toBeDefined();
	});
	it("gives a Watch customer no attack sections", () => {
		const data = opsReportData({ name: "Acme", tier: "watch", month: "2026-11", data: { findings, attacks: { blocked: 5 } }, snapshot: { cves: [{ open: 1 }] }, now: NOW, providerName: "P" });
		expect(data.attacks).toBeNull();
		expect(data.posture).toBeNull();
	});
});

describe("tenant isolation by construction", () => {
	it("the console's code reads only its own tables, never a customer's", () => {
		const dir = join(__dirname, "../../../lib/ops");
		const allowed = new Set(["opsCustomer", "opsBatch", "opsItem", "opsOutbound", "opsConsoleKey", "opsCustomerMonth", "$transaction"]);
		for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
			const source = readFileSync(join(dir, file), "utf8");
			for (const match of Array.from(source.matchAll(/\b(?:prisma|tx)\.(\$?[A-Za-z]+)\b/g))) expect([file, allowed.has(match[1])]).toEqual([file, true]);
		}
	});
});
