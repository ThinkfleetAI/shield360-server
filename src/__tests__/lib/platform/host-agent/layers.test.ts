/**
 * @jest-environment node
 *
 * SHIELD: host agent — the host layer of block everywhere, and the host layer
 * of the rules engine, say honestly what hosts do.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { hostLayer } from "@/lib/platform/blocking/host-layer";
import type { LayerContext } from "@/lib/platform/blocking/layers";
import { compileHostRule } from "@/lib/security/rules/host";
import type { SecurityRule } from "@/lib/security/rules/model";

const env = (id: string) => ({ databaseConfigId: id, projectId: "p", organisationId: "o", name: id, projectName: "P" });
const ctx = (over: Partial<LayerContext> = {}): LayerContext => ({
	blockId: "b1",
	organisationId: "o",
	environments: [env("db1"), env("db2")],
	actor: { kind: "ip", value: "203.0.113.9" },
	action: "block",
	paths: [],
	expiresAt: new Date(),
	ttlMinutes: 60,
	userId: "u",
	callerAddress: null,
	widenPaths: false,
	source: "block:b1",
	...over,
});

describe("block everywhere: host layer", () => {
	const layer = hostLayer({ reporting: async () => new Map([["db1", 3]]) });
	it("applies a single address where hosts report, and says nothing where none do", async () => {
		const out = await layer.enforce(ctx());
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({ layer: "host", databaseConfigId: "db1", status: "applied", detail: "3" });
	});
	it("does not support networks, other actors or challenges", async () => {
		expect((await layer.enforce(ctx({ actor: { kind: "ip", value: "203.0.113.0/24" } })))[0]).toMatchObject({ status: "not_supported", reason: "actor_not_supported" });
		expect((await layer.enforce(ctx({ actor: { kind: "country", value: "XX" } })))[0]).toMatchObject({ status: "not_supported" });
		expect((await layer.enforce(ctx({ action: "challenge" })))[0]).toMatchObject({ status: "not_supported", reason: "action_not_supported" });
	});
	it("releases by leaving the list", async () => {
		const out = await layer.release(ctx(), [{ id: "t", layer: "host", databaseConfigId: "db1", targetRef: null, targetName: "Host agents", status: "applied" }]);
		expect(out[0].status).toBe("removed");
	});
});

describe("rules engine: host layer", () => {
	const rule = (threat: unknown, enabled = true) => ({ id: "r1", enabled, threat, action: { type: "block" }, source: { kind: "any" }, enforcedAt: "auto" }) as unknown as SecurityRule;
	it("is after-the-fact report only for what the host can see", () => {
		const r = compileHostRule(rule({ kind: "attack", category: "command_injection" }), { hosts: 2, ebpf: 1, auto: false });
		expect(r.status).toBe("report_only");
		expect(r.notes.map((n) => n.code)).toEqual(["host_after_the_fact", "host_shell", "host_no_ebpf", "host_monitor_only"]);
	});
	it("is not enforced without hosts, and not applicable for what it cannot see", () => {
		expect(compileHostRule(rule({ kind: "attack", category: "ssrf" }), { hosts: 0, ebpf: 0, auto: true }).status).toBe("not_enforced");
		expect(compileHostRule(rule({ kind: "attack", category: "sql_injection" }), { hosts: 5, ebpf: 5, auto: true }).status).toBe("not_applicable");
		expect(compileHostRule(rule({ kind: "rate" }), { hosts: 5, ebpf: 5, auto: true }).status).toBe("not_applicable");
		expect(compileHostRule(rule({ kind: "attack", category: "ssrf" }, false), { hosts: 5, ebpf: 5, auto: true }).status).toBe("not_applicable");
	});
});
