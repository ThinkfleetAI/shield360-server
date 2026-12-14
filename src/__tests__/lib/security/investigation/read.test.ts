/**
 * @jest-environment node
 *
 * SHIELD: investigation — the reads behind the Investigation screen and the
 * attack story's new OS layer:
 *
 *   - every read names the caller's environment (the traces scope, the
 *     collector's tenant predicate, the logs' database config, Postgres'
 *     databaseConfigId) and is bounded by the window and a LIMIT
 *   - what a role may not see is not read: no host agent records or system
 *     logs without the host read permission, no agent spans without the agent
 *     permission
 *   - a host, an agent or a case of another environment is not found
 *   - host detections join the client by address or network, remote sides
 *     masked; they sit in the attack story's stages with their ATT&CK technique
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { assembleStory } from "@/lib/platform/analyst/case-investigation/attack-story/assemble";
import { gatherStory, type StoryReader } from "@/lib/platform/analyst/case-investigation/attack-story/gather";
import { hostMatches, readHostRecords, type HostReader } from "@/lib/platform/analyst/case-investigation/attack-story/hosts";
import { mitreFor } from "@/lib/platform/analyst/case-investigation/attack-story/mitre";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { buildSystemLogsQuery, networkPrefix, readInvestigation, type InvestigationReader } from "@/lib/security/investigation/read";
import type { InvestigationWindow } from "@/lib/security/investigation/shared";

const ENV = "db_a";
const NOW = new Date("2026-11-24T12:00:00.000Z");
const WINDOW: InvestigationWindow = { from: NOW.getTime() - 3_600_000, to: NOW.getTime(), given: false };
const TRACE = "a".repeat(32);

const detection = (over: Record<string, unknown> = {}) => ({
	id: "det_1",
	hostAgentId: "host_1",
	kind: "reverse_shell",
	severity: "critical",
	confidence: 0.95,
	at: new Date("2026-11-24T11:30:00.000Z"),
	status: "open",
	process: { pid: 4242, start: 7, name: "bash" },
	remote: "203.0.113.7",
	remotePort: 4444,
	file: null,
	action: { kind: "kill", status: "applied" },
	client: null,
	clientVia: "peer",
	...over,
});

function fakeReader(): InvestigationReader & { calls: { kind: string; env: string; sql?: string; params?: Record<string, unknown> }[] } {
	const calls: { kind: string; env: string; sql?: string; params?: Record<string, unknown> }[] = [];
	const hosts: HostReader = {
		detections: jest.fn(async (env: string) => {
			calls.push({ kind: "hosts", env });
			return [detection()];
		}),
		names: jest.fn(async (env: string) => {
			calls.push({ kind: "host_names", env });
			return new Map([["host_1", "web-1"]]);
		}),
	};
	return {
		calls,
		story: {
			traces: jest.fn(async (env: string, build: (table: string) => { sql: string; params: Record<string, unknown> }) => {
				const built = build("tenant_traces");
				calls.push({ kind: "traces", env, ...built });
				if (built.sql.includes("['shield360.edge.request_id'] != ''"))
					return [{ time: "2026-11-24 11:29:00.000", trace_id: TRACE, span_id: "1".repeat(16), service: "edge", method: "POST", route: "/upload", status: "200", answered: "false", edge_rules: ["waf.matched"], edge_decisions: ["monitor"], edge_attacks: ["rce"] }];
				return [{ time: "2026-11-24 11:29:01.000", trace_id: TRACE, span_id: "2".repeat(16), service: "shop-api", name: "POST /upload", span_kind: "SPAN_KIND_SERVER", status_code: "", tool: "", model: "gpt" }];
			}),
			collector: jest.fn(async (env: string, built: { sql: string; params: Record<string, unknown> }) => {
				calls.push({ kind: "collector", env, ...built });
				return [];
			}),
			actions: jest.fn(async (env: string) => {
				calls.push({ kind: "actions", env });
				return [];
			}),
		},
		hosts,
		logs: jest.fn(async (env: string, built: { sql: string; params: Record<string, unknown> }) => {
			calls.push({ kind: "logs", env, ...built });
			return [];
		}),
		findHost: jest.fn(async (env: string, host: string) => (env === ENV && host === "web-1" ? { id: "host_1", hostname: "web-1" } : null)),
		agent: jest.fn(async (env: string, id: string) => (env === ENV && id === "agt_1" ? { name: "Helper", calls: [] } : null)),
		case: jest.fn(async () => null),
	};
}

const FULL = { hosts: true, agents: true, clientIps: true, act: true };

describe("readInvestigation", () => {
	it("reads every layer of an address in the caller's environment only, each bounded", async () => {
		const reader = fakeReader();
		const result = await readInvestigation(ENV, { kind: "ip", value: "203.0.113.7" }, WINDOW, FULL, reader, NOW);
		expect(result.ok).toBe(true);
		expect(reader.calls.length).toBeGreaterThan(4);
		expect(reader.calls.every((c) => c.env === ENV)).toBe(true);
		for (const c of reader.calls.filter((x) => x.sql)) expect(c.sql).toMatch(/LIMIT \d+/);
		for (const c of reader.calls.filter((x) => x.kind === "collector")) expect(c.sql).toContain(tenantPredicate(ENV));
		const kinds = new Set(reader.calls.map((c) => c.kind));
		expect(kinds).toEqual(new Set(["traces", "collector", "logs", "actions", "hosts", "host_names"]));
		if (!result.ok) return;
		const host = result.raw.records.find((r) => r.kind === "host");
		expect(host).toMatchObject({ kind: "host", host: "web-1", remote: "203.0.113.0/24", detection: "reverse_shell" });
		expect(result.raw.reads).toMatchObject({ edge: "read", app: "read", os: "read" });
	});

	it("reads no host agent record or system log without the host read permission, and no agent spans without the agent one", async () => {
		const reader = fakeReader();
		const result = await readInvestigation(ENV, { kind: "ip", value: "203.0.113.7" }, WINDOW, { hosts: false, agents: false, clientIps: true, act: false }, reader, NOW);
		expect(reader.calls.some((c) => c.kind === "hosts" || c.kind === "host_names")).toBe(false);
		expect(reader.calls.some((c) => c.kind === "logs" && c.params?.sources)).toBe(false);
		expect(result.ok && result.raw.reads.os).toBe("denied");
		expect(result.ok && result.raw.records.some((r) => r.kind === "span" && r.model)).toBe(false);
	});

	it("does not find a host, an agent or a case of another environment", async () => {
		const reader = fakeReader();
		expect(await readInvestigation("db_b", { kind: "host", value: "web-1" }, WINDOW, FULL, reader, NOW)).toEqual({ ok: false, reason: "not_found" });
		expect(await readInvestigation("db_b", { kind: "agent", value: "agt_1" }, WINDOW, FULL, reader, NOW)).toEqual({ ok: false, reason: "not_found" });
		expect(await readInvestigation("db_b", { kind: "case", value: "ckabcdefghijklmnopqrst" }, WINDOW, FULL, reader, NOW)).toEqual({ ok: false, reason: "not_found" });
	});

	it("reads one host's detections and its own system logs", async () => {
		const reader = fakeReader();
		const result = await readInvestigation(ENV, { kind: "host", value: "web-1" }, WINDOW, FULL, reader, NOW);
		expect(result.ok).toBe(true);
		const logs = reader.calls.find((c) => c.kind === "logs");
		expect(logs?.params).toMatchObject({ host: "web-1", sources: ["system", "syslog", "file"] });
		expect(reader.calls.some((c) => c.kind === "traces")).toBe(false);
	});
});

describe("system log reads", () => {
	it("binds every value and stays bounded", () => {
		const built = buildSystemLogsQuery("otel_logs", { start: new Date(WINDOW.from), end: new Date(WINDOW.to) }, { text: "203.0.113.", signInOnly: true });
		expect(built.sql).not.toContain("203.0.113");
		expect(built.sql).toContain("{text:String}");
		expect(built.sql).toMatch(/LIMIT 150$/);
		expect(networkPrefix("203.0.113.0/24")).toBe("203.0.113.");
		expect(networkPrefix("2001:db8:1::/48")).toBe("2001:db8:1:");
		expect(networkPrefix("10.0.0.0/8")).toBeNull();
	});
});

describe("the attack story's OS layer", () => {
	it("joins detections to the client by address or by network", () => {
		expect(hostMatches({ client: null, remote: "203.0.113.7", hostAgentId: "h" }, { address: "203.0.113.7" })).toBe(true);
		expect(hostMatches({ client: "198.51.100.1", remote: null, hostAgentId: "h" }, { address: "203.0.113.7" })).toBe(false);
		expect(hostMatches({ client: null, remote: "203.0.113.99", hostAgentId: "h" }, { network: "203.0.113.0/24" })).toBe(true);
		expect(hostMatches({ client: null, remote: "198.51.100.1", hostAgentId: "h" }, { network: "203.0.113.0/24" })).toBe(false);
		expect(hostMatches({ client: null, remote: null, hostAgentId: "h2" }, { hostAgentId: "h" })).toBe(false);
	});

	it("reads nothing with nothing to match on", async () => {
		const reader: HostReader = { detections: jest.fn(), names: jest.fn() };
		expect(await readHostRecords(ENV, { start: new Date(0), end: NOW }, {}, reader)).toEqual({ records: [], truncated: false });
		expect(reader.detections).not.toHaveBeenCalled();
	});

	it("files a host's detection under its stage and ATT&CK technique, and its kill under the outcome", async () => {
		const reader = fakeReader();
		const { records } = await readHostRecords(ENV, { start: new Date(WINDOW.from), end: NOW }, { address: "203.0.113.7" }, reader.hosts);
		const story = assembleStory({ client: null, isSubject: false, records, computeRate: null, window: { start: new Date(WINDOW.from), end: NOW }, truncated: false, now: NOW });
		expect(story.steps.map((s) => s.stage)).toEqual(["exploit", "outcome"]);
		expect(story.steps[0].technique.id).toBe("T1059.004");
		expect(story.steps[0].confidence).toBe("medium");
		expect(story.path.nodes.some((n) => n.kind === "host")).toBe(true);
		expect(mitreFor("data", { attacks: [], rules: [], authFailures: 0, notFound: 0, dbCalls: 0, toolCalls: 0, agentKey: false, sensitive: 0, exfiltrated: false, hostKinds: ["metadata_credential_theft"] }).technique.id).toBe("T1552.005");
	});

	it("is part of a case's attack story when the reader has it", async () => {
		const reader = fakeReader();
		const story: StoryReader = {
			traces: async () => [{ client: "203.0.113.7", network: "203.0.113.0/24", requests: 3, waf: 1, edge_events: 1 }],
			collector: async () => [],
			actions: async () => [],
			appCosts: async () => null,
			isSubject: async () => false,
			hosts: (env, w, c) => readHostRecords(env, w, { address: c.client }, reader.hosts),
		};
		const gathered = await gatherStory(story, { id: "ck1", title: "t", evidence: [] } as never, ENV, { start: new Date(WINDOW.from), end: NOW });
		expect(gathered.records.some((r) => r.kind === "host")).toBe(true);
	});
});
