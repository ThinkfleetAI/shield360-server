/**
 * @jest-environment node
 *
 * SHIELD: identity-aware access — a heartbeat from an Edge instance that
 * cannot enforce sign-in, on a route a sign-in rule covers, raises an alert.
 */
const mockEmit = jest.fn(async (_input: unknown) => undefined);
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: (input: unknown) => mockEmit(input) }));
const mockRuleSet = jest.fn();
jest.mock("@/lib/security/rules/store", () => ({ getRuleSet: (...a: unknown[]) => mockRuleSet(...a) }));
jest.mock("@/lib/platform/response-rules/store", () => ({ environmentOf: async () => ({ databaseConfigId: "db_a", projectId: "proj_a", organisationId: "org_a" }) }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { edgeInstance: { findFirst: async () => ({ name: "edge-old" }) } } }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { parseRule } from "@/lib/security/rules/model";
import { alertOnSignInGap } from "@/lib/security/rules/sign-in-alert";

const requireShop = (() => {
	const p = parseRule({ id: "signin", name: "Shop sign-in", threat: { kind: "any_request" }, target: { apps: ["shop"] }, action: { type: "require_sign_in", signIn: { providers: ["okta"] } } });
	if (!p.ok) throw new Error(p.problem);
	return p.rule;
})();
const stored = (rules = [requireShop]) => ({ set: { rules, groups: { packs: {}, crawlerVerify: null } }, version: 2, hash: "h", appRoutes: { shop: ["web"] }, updatedAt: null, changedByUserId: null });
const device = { id: "dev1", databaseConfigId: "db_a" };

beforeEach(() => {
	jest.clearAllMocks();
	mockRuleSet.mockImplementation(async () => stored());
});

it("alerts when an old Edge serves a route behind sign-in", async () => {
	expect(await alertOnSignInGap(device, { version: "1.0.12", health: "ok", policyVersion: "", routes: [{ name: "web", ai: false }], counters: {} })).toBe(true);
	expect(mockEmit).toHaveBeenCalledTimes(1);
	expect(mockEmit.mock.calls[0][0]).toMatchObject({ organisationId: "org_a", kind: "edge.sign_in_not_enforced", severity: "critical", link: "/security/rules", attributes: { instance: "edge-old", reason: "old_version", rules: 1 } });
	expect((mockEmit.mock.calls[0][0] as { dedupeKey: string }).dedupeKey).toMatch(/^edge-sign-in-gap:[0-9a-f]{24}$/);
});

it("alerts for a community build and an unlicensed commercial build", async () => {
	await alertOnSignInGap(device, { version: "1.1.0", health: "ok", policyVersion: "", routes: [{ name: "web", ai: false }], counters: {}, edition: "community", capabilities: [] });
	await alertOnSignInGap(device, { version: "1.1.0", health: "ok", policyVersion: "", routes: [{ name: "web", ai: false }], counters: {}, edition: "commercial", capabilities: [] });
	expect(mockEmit.mock.calls.map((c) => (c[0] as { attributes: { reason: string } }).attributes.reason)).toEqual(["community", "not_licensed"]);
});

it("stays quiet for an instance that enforces sign-in, or that serves no covered route", async () => {
	expect(await alertOnSignInGap(device, { version: "1.1.0", health: "ok", policyVersion: "", routes: [{ name: "web", ai: false }], counters: {}, edition: "commercial", capabilities: ["auth_proxy"] })).toBe(false);
	expect(mockRuleSet).not.toHaveBeenCalled();
	expect(await alertOnSignInGap(device, { version: "1.0.12", health: "ok", policyVersion: "", routes: [{ name: "api", ai: false }], counters: {} })).toBe(false);
	mockRuleSet.mockImplementation(async () => stored([]));
	expect(await alertOnSignInGap(device, { version: "1.0.12", health: "ok", policyVersion: "", routes: [{ name: "web", ai: false }], counters: {} })).toBe(false);
	expect(mockEmit).not.toHaveBeenCalled();
});

it("never throws", async () => {
	mockRuleSet.mockImplementation(async () => {
		throw new Error("db down");
	});
	expect(await alertOnSignInGap(device, { version: "1.0.12", health: "ok", policyVersion: "", routes: [{ name: "web", ai: false }], counters: {} })).toBe(false);
});
