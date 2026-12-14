/**
 * @jest-environment node
 *
 * SHIELD: managed tiers — what an action request, a playbook and a playbook
 * trigger must look like: one of the four actions with valid details (never a
 * private address, a too-wide network or "*" as a route), a reason, a bounded
 * duration (never on a device revocation); a playbook's limits; and the scope
 * check a trigger must pass.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { checkPlaybookScope, parseActionRequest, parseDecision, parsePlaybookInput, parsePlaybookTrigger, requestExpired, requestExpiry } from "@/lib/managed/actions-policy";

const valid = { findingId: "f1", kind: "block_address", params: { address: "203.0.113.7" }, reason: "Credential stuffing" };

describe("an action request", () => {
	it("reads each of the four actions", () => {
		expect(parseActionRequest(valid)[1]).toMatchObject({ findingId: "f1", params: { kind: "block_address", address: "203.0.113.7" }, durationMinutes: null });
		expect(parseActionRequest({ ...valid, kind: "virtual_patch", params: { advisory: "CVE-2025-29927", asset: "shop" } })[1]!.params).toEqual({ kind: "virtual_patch", advisory: "CVE-2025-29927", asset: "shop", layer: "edge" });
		expect(parseActionRequest({ ...valid, kind: "route_waf_block", params: { route: "checkout" } })[1]!.params).toEqual({ kind: "route_waf_block", route: "checkout" });
		expect(parseActionRequest({ ...valid, kind: "revoke_device", params: { kid: "dev_12345678" } })[1]!.params).toEqual({ kind: "revoke_device", kid: "dev_12345678" });
	});

	it("refuses what the console's own paths refuse", () => {
		for (const bad of [
			{ ...valid, params: { address: "10.0.0.1" } },
			{ ...valid, params: { address: "203.0.0.0/8" } },
			{ ...valid, params: { address: "not an ip" } },
			{ ...valid, kind: "route_waf_block", params: { route: "*" } },
			{ ...valid, kind: "revoke_device", params: { kid: "x" } },
			{ ...valid, kind: "virtual_patch", params: { advisory: "CVE-2025-29927", asset: "shop", layer: "kernel" } },
			{ ...valid, kind: "shutdown" },
			{ ...valid, reason: "" },
			{ ...valid, findingId: undefined },
			{ ...valid, durationMinutes: 2 },
			{ ...valid, durationMinutes: 8 * 24 * 60 },
			{ ...valid, kind: "revoke_device", params: { kid: "dev_12345678" }, durationMinutes: 60 },
			[],
			null,
		]) {
			expect(parseActionRequest(bad)[0]).not.toBeNull();
		}
	});

	it("lapses 72 hours after it is made", () => {
		const now = new Date("2026-11-23T12:00:00Z");
		const expiresAt = requestExpiry(now);
		expect(expiresAt.toISOString()).toBe("2026-11-26T12:00:00.000Z");
		expect(requestExpired({ status: "pending", expiresAt }, new Date("2026-11-26T11:59:59Z"))).toBe(false);
		expect(requestExpired({ status: "pending", expiresAt }, new Date("2026-11-26T12:00:00Z"))).toBe(true);
		expect(requestExpired({ status: "executed", expiresAt }, new Date("2027-01-01"))).toBe(false);
	});

	it("takes an optional note with a decision", () => {
		expect(parseDecision(undefined)[1]).toEqual({ note: null });
		expect(parseDecision({ note: " ok " })[1]).toEqual({ note: "ok" });
		expect(parseDecision({ note: "x".repeat(1001) })[0]).not.toBeNull();
		expect(parseDecision("nope")[0]).not.toBeNull();
	});
});

describe("a playbook", () => {
	it("times the always-timed templates, 24 hours by default", () => {
		expect(parsePlaybookInput({ template: "block_address", databaseConfigId: "db_a" })[1]).toMatchObject({ maxDurationMinutes: 1440, name: expect.any(String) });
		expect(parsePlaybookInput({ template: "virtual_patch_kev", databaseConfigId: "db_a" })[1]).toMatchObject({ maxDurationMinutes: null, layer: "edge", apps: [] });
	});

	it("needs routes for the route template, and refuses bad limits", () => {
		expect(parsePlaybookInput({ template: "route_waf_block", databaseConfigId: "db_a" })[0]).not.toBeNull();
		expect(parsePlaybookInput({ template: "route_waf_block", databaseConfigId: "db_a", routes: ["checkout"] })[1]).toMatchObject({ routes: ["checkout"] });
		expect(parsePlaybookInput({ template: "block_address", databaseConfigId: "db_a", maxDurationMinutes: 99999 })[0]).not.toBeNull();
		expect(parsePlaybookInput({ template: "anything", databaseConfigId: "db_a" })[0]).not.toBeNull();
		expect(parsePlaybookInput({ template: "block_address" })[0]).not.toBeNull();
	});

	it("reads a trigger for its own template's action", () => {
		expect(parsePlaybookTrigger({ params: { address: "203.0.113.7" }, reason: "attack" }, "block_address")[1]).toMatchObject({ params: { kind: "block_address" } });
		expect(parsePlaybookTrigger({ params: { address: "203.0.113.7" } }, "block_address")[0]).not.toBeNull();
	});
});

describe("a trigger's scope", () => {
	const block = { template: "block_address", maxDurationMinutes: 1440, routes: [], apps: [], layer: null };
	it("caps the duration at the playbook's longest and times every timed run", () => {
		expect(checkPlaybookScope(block, { params: { kind: "block_address", address: "203.0.113.7" }, durationMinutes: null })).toEqual({ ok: true, durationMinutes: 1440 });
		expect(checkPlaybookScope(block, { params: { kind: "block_address", address: "203.0.113.7" }, durationMinutes: 60 })).toEqual({ ok: true, durationMinutes: 60 });
		expect(checkPlaybookScope(block, { params: { kind: "block_address", address: "203.0.113.7" }, durationMinutes: 2000 })).toEqual({ ok: false, reason: "duration" });
	});

	it("keeps to the routes, apps, layer and KEV advisories it names", () => {
		const routes = { ...block, template: "route_waf_block", routes: ["checkout"] };
		expect(checkPlaybookScope(routes, { params: { kind: "route_waf_block", route: "admin" }, durationMinutes: null })).toEqual({ ok: false, reason: "route" });
		expect(checkPlaybookScope(routes, { params: { kind: "block_address", address: "203.0.113.7" }, durationMinutes: null })).toEqual({ ok: false, reason: "kind" });
		const kev = { template: "virtual_patch_kev", maxDurationMinutes: null, routes: [], apps: ["shop"], layer: "sdk" };
		const patch = (asset: string, layer: "edge" | "sdk") => ({ params: { kind: "virtual_patch" as const, advisory: "CVE-2025-29927", asset, layer }, durationMinutes: null });
		expect(checkPlaybookScope(kev, patch("blog", "sdk"), { kev: true })).toEqual({ ok: false, reason: "app" });
		expect(checkPlaybookScope(kev, patch("shop", "edge"), { kev: true })).toEqual({ ok: false, reason: "layer" });
		expect(checkPlaybookScope(kev, patch("shop", "sdk"), { kev: false })).toEqual({ ok: false, reason: "not_kev" });
		expect(checkPlaybookScope(kev, patch("shop", "sdk"), { kev: true })).toEqual({ ok: true, durationMinutes: null });
	});
});
