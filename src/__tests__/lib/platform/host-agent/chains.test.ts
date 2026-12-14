/**
 * @jest-environment node
 *
 * SHIELD: host findings in the actor's attack chain (#988): Edge probing,
 * then RASP SQL injection, then a shell spawned on the host is a full
 * compromise, with the stage, the evidence and the confidence. Decoy hits
 * stay trap hits (not counted twice).
 */
import { hostChainDeltas } from "@/lib/platform/host-agent/chains";
import { classify, emptyState, isConfirmed, mergeState, parseState } from "@/lib/platform/rogue/chains/classify";
import { raspDelta } from "@/lib/platform/rogue/chains/ingest";

const AT = new Date("2026-11-20T12:00:10Z");
const det = (over: Partial<Parameters<typeof hostChainDeltas>[0]> = {}) => ({ id: "hd1", kind: "shell_from_web" as const, confidence: 0.85, at: AT, remote: null, client: "198.51.100.20", ...over });

describe("host findings as chain deltas", () => {
	it("tie a web compromise to its client, and a reverse shell to its destination too", () => {
		expect(hostChainDeltas(det()).map((x) => x.actor)).toEqual(["198.51.100.20"]);
		const rs = hostChainDeltas(det({ kind: "reverse_shell", remote: "203.0.113.66", confidence: 0.9 }));
		expect(rs.map((x) => x.actor).sort()).toEqual(["198.51.100.20", "203.0.113.66"]);
		expect(rs[0].delta).toMatchObject({ hostFindings: 1, hostCompromise: 1, hostKinds: ["reverse_shell"], hostRefs: ["host:hd1"], hostConfidence: 0.9 });
	});

	it("skip decoys, findings without an actor, and private addresses", () => {
		expect(hostChainDeltas(det({ kind: "decoy_port_touched" }))).toEqual([]);
		expect(hostChainDeltas(det({ kind: "unexpected_outbound" }))).toEqual([]);
		expect(hostChainDeltas(det({ client: null }))).toEqual([]);
		expect(hostChainDeltas(det({ client: "10.0.0.9" }))).toEqual([]);
		expect(hostChainDeltas(det({ kind: "sensitive_file_read" }))[0].delta).toMatchObject({ hostFindings: 1, hostCompromise: 0 });
	});
});

describe("the chain", () => {
	it("Edge probing, RASP SQL injection, then a shell on the host: host_compromise, fast path, evidence and confidence", () => {
		const t = AT.getTime();
		let s = mergeState(emptyState(), { wafEvents: 3, wafRules: ["942100"], wafCategories: ["sqli"], requests: 3, firstMs: t - 5000, lastMs: t - 4000 });
		s = mergeState(s, raspDelta({ traceId: "a".repeat(32), attack: "sql_injection", rule: "sqli", decision: "monitored", count: 1, at: t - 3000 }));
		const before = classify(s);
		expect(before.stage).toBe("data_access");
		s = mergeState(s, hostChainDeltas(det())[0].delta);
		const c = classify(s);
		expect(c.stages).toEqual(["probing", "exploitation", "data_access", "host_compromise"]);
		expect(c.stage).toBe("host_compromise");
		expect(c.fastPath).toBe("host_compromise");
		expect(c.likelihood).toBeGreaterThan(before.likelihood);
		expect(c.reasons).toContainEqual({ code: "host_compromise", value: 1 });
		expect(c.evidence).toContainEqual({ source: "host", stage: "host_compromise", count: 1, label: "shell_from_web@85%", ref: "host:hd1" });
		expect(isConfirmed(c, 0.99)).toBe(true);
	});

	it("a credential read alone is data access, not a compromise", () => {
		const c = classify(mergeState(emptyState(), hostChainDeltas(det({ kind: "sensitive_file_read", confidence: 0.85 }))[0].delta));
		expect(c.stages).toEqual(["data_access"]);
		expect(c.fastPath).toBeNull();
	});

	it("the host counts survive storage", () => {
		const s = mergeState(emptyState(), hostChainDeltas(det())[0].delta);
		expect(parseState(JSON.parse(JSON.stringify(s)))).toMatchObject({ hostFindings: 1, hostCompromise: 1, hostKinds: ["shell_from_web"], hostConfidence: 0.85 });
		expect(parseState({ hostConfidence: 7 }).hostConfidence).toBe(1);
	});
});
