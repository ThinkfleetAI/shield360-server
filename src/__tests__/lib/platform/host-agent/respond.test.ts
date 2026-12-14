/**
 * @jest-environment node
 *
 * SHIELD: host agent — Shield360's part: a decoy port touch is a trap hit for
 * AI Defense; an attacker's public address is blocked everywhere only when
 * the organization's host settings say so.
 */
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { DEFAULT_HOST_SETTINGS } from "@/lib/platform/host-agent/model";
import { clientDecision, fanOutDecision, respondToDetections, type FanOutDeps } from "@/lib/platform/host-agent/respond";
import type { StoredDetection } from "@/lib/platform/host-agent/store";

const auto = { ...DEFAULT_HOST_SETTINGS, mode: "auto" as const, threshold: 0.9, fanOut: true };
const det = (over: Partial<StoredDetection> = {}): StoredDetection =>
	({ id: "d1", agentDetectionId: "a1", kind: "reverse_shell", severity: "critical", confidence: 0.95, at: new Date(), process: null, remote: "203.0.113.9", remotePort: 4444, localPort: null, file: null, category: null, peer: null, peerConns: [], decoy: null, evidence: [], score: null, action: null, databaseConfigId: "db1", hostAgentId: "h1", hostname: "web-1", ...over }) as StoredDetection;

it("decides fan-out from the settings and the address", () => {
	expect(fanOutDecision(det(), auto)).toEqual({ block: true, address: "203.0.113.9" });
	expect(fanOutDecision(det(), DEFAULT_HOST_SETTINGS)).toEqual({ block: false, reason: "monitor_mode" });
	expect(fanOutDecision(det(), { ...auto, fanOut: false })).toEqual({ block: false, reason: "fan_out_off" });
	expect(fanOutDecision(det({ confidence: 0.5 }), auto)).toEqual({ block: false, reason: "below_threshold" });
	expect(fanOutDecision(det({ remote: "10.0.0.9" }), auto)).toEqual({ block: false, reason: "not_public" });
	expect(fanOutDecision(det({ kind: "sensitive_file_read" }), auto)).toEqual({ block: false, reason: "kind" });
	expect(fanOutDecision(det(), { ...auto, allowAddresses: ["203.0.113.9"] })).toEqual({ block: false, reason: "allow_listed" });
});

it("blocks each address once, reports decoy hits as traps, and audits", async () => {
	const deps: FanOutDeps = { block: jest.fn(async () => "blk1"), trap: jest.fn(), audit: jest.fn(async () => undefined), link: jest.fn(async () => undefined), flag: jest.fn(async () => undefined), chain: jest.fn() };
	const out = await respondToDetections({ hostname: "web-1", databaseConfigId: "db1" }, "org1", [det(), det({ id: "d2" }), det({ id: "d3", kind: "decoy_port_touched", remote: "198.51.100.7", localPort: 2222, confidence: 0.95 })], auto, deps);
	expect(out).toEqual({ blocked: 2, traps: 1 });
	expect(deps.block).toHaveBeenCalledTimes(2);
	expect(deps.trap).toHaveBeenCalledWith(expect.objectContaining({ actor: "198.51.100.7", databaseConfigId: "db1" }));
	expect(deps.link).toHaveBeenCalledWith("d1", "blk1");
	expect(deps.audit).toHaveBeenCalledWith("org1", "host_agent.block_everywhere", "blk1", expect.objectContaining({ kind: "reverse_shell" }));
});

it("in monitor mode, nothing is blocked (traps still count)", async () => {
	const deps: FanOutDeps = { block: jest.fn(async () => "blk1"), trap: jest.fn(), audit: jest.fn(async () => undefined), link: jest.fn(async () => undefined), flag: jest.fn(async () => undefined), chain: jest.fn() };
	const out = await respondToDetections({ hostname: "web-1", databaseConfigId: "db1" }, "org1", [det({ kind: "decoy_port_touched" })], DEFAULT_HOST_SETTINGS, deps);
	expect(out).toEqual({ blocked: 0, traps: 1 });
	expect(deps.block).not.toHaveBeenCalled();
});

describe("the protection triangle's fourth corner", () => {
	const deps = (): FanOutDeps => ({ block: jest.fn(async () => "blk9"), trap: jest.fn(), audit: jest.fn(async () => undefined), link: jest.fn(async () => undefined), flag: jest.fn(async () => undefined), chain: jest.fn() });

	it("blocks the client behind a shell from the web at Edge (fast path) and everywhere, once", async () => {
		const d = deps();
		const web = det({ kind: "shell_from_web", remote: null, confidence: 0.92 });
		await respondToDetections({ hostname: "web-1", databaseConfigId: "db1" }, "org1", [{ ...web, client: "198.51.100.20" }, { ...web, id: "d2", client: "198.51.100.20" }], auto, d);
		expect(d.flag).toHaveBeenCalledTimes(1);
		expect(d.flag).toHaveBeenCalledWith({ databaseConfigId: "db1", address: "198.51.100.20", ttlSeconds: auto.ttlMinutes * 60 });
		expect(d.block).toHaveBeenCalledWith(expect.objectContaining({ address: "198.51.100.20" }));
		expect(d.audit).toHaveBeenCalledWith("org1", "host_agent.block_client", "blk9", expect.objectContaining({ kind: "shell_from_web", edge: true }));
	});

	it("never blocks in monitor mode, below the threshold, or a private client; the chain still learns", async () => {
		const d = deps();
		const web = det({ kind: "shell_from_web", remote: null, confidence: 0.92 });
		await respondToDetections({ hostname: "web-1", databaseConfigId: "db1" }, "org1", [{ ...web, client: "198.51.100.20" }], DEFAULT_HOST_SETTINGS, d);
		await respondToDetections({ hostname: "web-1", databaseConfigId: "db1" }, "org1", [{ ...web, confidence: 0.5, client: "198.51.100.21" }, { ...web, client: "10.0.0.3" }], auto, d);
		expect(d.flag).not.toHaveBeenCalled();
		expect(clientDecision({ kind: "decoy_file_touched", confidence: 1, client: "198.51.100.20" }, auto)).toEqual({ block: false, reason: "kind" });
		expect(d.chain).toHaveBeenCalledWith("db1", "198.51.100.20", expect.objectContaining({ hostCompromise: 1, hostKinds: ["shell_from_web"] }));
		expect((d.chain as jest.Mock).mock.calls.some((c) => c[1] === "10.0.0.3")).toBe(false);
	});
});
