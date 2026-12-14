/**
 * @jest-environment node
 *
 * SHIELD: Defend — its block-everywhere layer puts an address on the shared
 * list every Defend instance reads (within ~5 s) and says honestly when no app
 * runs Defend; it never claims an ASN, country or path-scoped block.
 */
jest.mock("@/lib/platform/security-command/act", () => ({ placeBlock: jest.fn() }));
jest.mock("@/lib/security/defend/store", () => ({ installedApps: jest.fn() }));
import { defendFeed } from "@/lib/security/defend/feed";

const env = { databaseConfigId: "cfg-1", projectId: "p1", organisationId: "o1", name: "prod", projectName: "shop" };
const ctx = (over: Record<string, unknown> = {}) =>
	({ blockId: "b1", organisationId: "o1", environments: [env], actor: { kind: "ip", value: "203.0.113.9" }, action: "block", paths: [], expiresAt: new Date(), ttlMinutes: 60, userId: "u1", callerAddress: null, widenPaths: false, source: "block:b1", ...over }) as never;

it("applies an address block where apps run Defend", async () => {
	const placeBlock = jest.fn(async () => ({ ok: true, action: { id: "ra1" } }));
	const out = await defendFeed({ placeBlock: placeBlock as never, installedApps: async () => [{ app: "shop" }] }).enforce(ctx());
	expect(out[0]).toMatchObject({ layer: "defend_sdk", status: "applied", targetRef: "ra1" });
	expect(placeBlock).toHaveBeenCalledWith({ databaseConfigId: "cfg-1", projectId: "p1", organisationId: "o1" }, expect.objectContaining({ op: "block", target: "203.0.113.9" }), "u1", null);
});

it("says so when no app runs Defend, without placing anything", async () => {
	const placeBlock = jest.fn();
	const out = await defendFeed({ placeBlock: placeBlock as never, installedApps: async () => [] }).enforce(ctx());
	expect(out[0]).toMatchObject({ status: "not_supported", reason: "layer_unavailable" });
	expect(out[0].detail).toContain("Defend");
	expect(placeBlock).not.toHaveBeenCalled();
});

it("refuses other actors and unwidened paths, and carries guardrail refusals", async () => {
	const deps = { placeBlock: jest.fn(async () => ({ ok: false, reason: "allow_listed" })) as never, installedApps: async () => [{ app: "shop" }] };
	expect((await defendFeed(deps).enforce(ctx({ actor: { kind: "asn", value: "15169" } })))[0].reason).toBe("actor_not_supported");
	expect((await defendFeed(deps).enforce(ctx({ paths: ["/admin"] })))[0].reason).toBe("paths_not_supported");
	expect((await defendFeed(deps).enforce(ctx()))[0]).toMatchObject({ status: "failed", reason: "allow_listed" });
});
