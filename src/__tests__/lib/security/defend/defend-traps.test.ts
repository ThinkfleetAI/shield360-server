/**
 * @jest-environment node
 *
 * SHIELD: Defend traps — the server's crumb copy is the SDK's, byte for byte
 * (the shared honeypot spec); the gateway's fake tools and credentials verify
 * from the secret alone, attribute foreign use, and never take a real tool's
 * name; AI Defense counts tripwires, fake tools and trails.
 */
import { readFileSync } from "fs";
import { join } from "path";
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
import { Crumbs } from "@/lib/security/defend/crumb";
import { credentialHit, fakeKeyFor, honeyAnswer, honeyToolHit, honeyTools } from "@/lib/security/defend/gateway-traps";
import { countTraps } from "@/lib/security/defend/traps-provider";

const crumbs = new Crumbs(Buffer.from("0123456789abcdef0123456789abcdef"), 86_400, 1, () => 20000 * 86_400_000);

it("keeps a byte-identical copy of the SDK's crumbs", () => {
	const repo = join(__dirname, "..", "..", "..", "..", "..", "..", "..");
	expect(readFileSync(join(repo, "src/client/src/lib/security/defend/crumb.ts")).equals(readFileSync(join(repo, "sdk/typescript/src/defend-traps/crumb.ts")))).toBe(true);
});

it("lists honey tools that verify on a call, and attributes another agent's", () => {
	const tools = honeyTools(crumbs, "agent-a", ["search"]);
	expect(tools.map((t) => t.name.replace(/[a-z2-7]{32}$/, ""))).toEqual(["internal_admin_export_", "get_service_credentials_"]);
	expect(honeyToolHit(crumbs, "agent-a", tools[0].name)).toMatchObject({ kind: "fake_mcp_tool", state: "fresh", foreign: false });
	expect(honeyToolHit(crumbs, "agent-b", tools[0].name)?.foreign).toBe(true);
	expect(honeyToolHit(crumbs, "agent-a", "internal_admin_export_" + "a".repeat(32))).toBeNull();
	expect(honeyToolHit(crumbs, "agent-a", "search")).toBeNull();
	expect(honeyTools(crumbs, "agent-a", [tools[0].name])).toHaveLength(1);
});

it("hands out a fake key that is a canary in any later call, and matches no real key format", () => {
	const key = fakeKeyFor(crumbs, "agent-a");
	expect(key).toMatch(/^key_[a-z2-7]{32}$/);
	expect(JSON.stringify(honeyAnswer(crumbs, "agent-a", "get_service_credentials_x"))).toContain(key);
	expect(credentialHit(crumbs, "agent-a", { headers: { Authorization: `Bearer ${key}` } }, "http_get")).toMatchObject({ kind: "fake_credential", foreign: false });
	expect(credentialHit(crumbs, "agent-a", { q: "hello" }, "search")).toBeNull();
});

it("counts tripwires, fake tools and trails for AI Defense", () => {
	expect(
		countTraps([
			{ reasons: ["trap:honeypot", "level:4"], count: 2 },
			{ reasons: ["trap:fake_mcp_tool", "level:4"], count: 1 },
			{ reasons: ["trap:honeypot", "level:2"], count: 5 },
			{ reasons: ["trap:honeypot", "level:1"], count: 9 },
		])
	).toEqual({ llmTripwires: 2, fakeMcpTools: 1, tarpit: 5 });
});
