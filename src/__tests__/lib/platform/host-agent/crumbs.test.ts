/**
 * @jest-environment node
 *
 * SHIELD: host agent decoys on the shared crumb spec — the host fingerprint
 * agrees with the Go generator (cli/internal/crumb), crumbs are parsed
 * strictly, and a credential from a host's decoy presented at Edge joins
 * the host's own decoy hit into one actor and one trail.
 */
import { hostFingerprint } from "@/lib/platform/host-agent/crumbs";
import { parseCrumb, parseDetection, sentenceParts } from "@/lib/platform/host-agent/model";
import { honeypotView, hostCrumbHits, type HoneypotHit } from "@/lib/platform/edge/honeypots";

const NOW = new Date("2026-11-20T12:00:00Z");

describe("host crumb owner", () => {
	it("matches the Go vector (cli/internal/crumb TestVector)", () => {
		expect(hostFingerprint("host-0001")).toBe("d1f1382d9c9e");
		expect(hostFingerprint("host-0002")).not.toBe("d1f1382d9c9e");
	});
});

describe("crumbs from an agent", () => {
	it("are shaped strictly and never carry a token", () => {
		expect(parseCrumb({ kind: "credential", state: "burned", owner: "d1f1382d9c9e", foreign: true, epoch: 20000, level: 3, token: "x".repeat(32) })).toEqual({
			kind: "credential",
			state: "burned",
			owner: "d1f1382d9c9e",
			foreign: true,
			epoch: 20000,
			level: 3,
		});
		expect(parseCrumb({ kind: "secret", state: "fresh" })).toBeNull();
		expect(parseCrumb({ kind: "credential", state: "stolen" })).toBeNull();
		expect(parseCrumb({ kind: "network", owner: "<script>", level: 9 })).toEqual({ kind: "network", state: "", owner: "", foreign: false, epoch: 0, level: 1 });
		expect(parseCrumb("credential")).toBeNull();
	});

	it("come with crumb_used detections", () => {
		const d = parseDetection({ id: "a1", kind: "crumb_used", severity: "critical", confidence: 0.99, at: NOW.toISOString(), process: { pid: 7, name: "curl" }, crumb: { kind: "credential", state: "fresh", owner: "5330e5f83644", foreign: true, level: 3 } }, NOW);
		expect(d).toMatchObject({ kind: "crumb_used", crumb: { owner: "5330e5f83644", foreign: true } });
		expect(sentenceParts({ ...d!, file: null, decoy: null }).key).toBe("HA_SENTENCE_CRUMB_USED");
	});
});

describe("one trail across Edge and hosts", () => {
	const host = hostFingerprint("host-0001");
	const edgeHit = (over: Partial<HoneypotHit>): HoneypotHit => ({ time: "2026-11-20 11:00:00", client: "203.0.113.0/24", surface: "web", kind: "credential", level: 3, decoy: "credential", state: "fresh", owner: host, foreign: true, decision: "blocked", ...over });

	it("joins a host decoy read and the stolen credential used at Edge", () => {
		const hostHits = hostCrumbHits([
			{ at: new Date("2026-11-20T10:00:00Z"), hostname: "web-1", remote: null, decoy: "/var/backups/.env.production", kind: "decoy_file_touched", crumb: { kind: "credential", state: "fresh", owner: host, foreign: false, level: 1 }, blocked: false },
			{ at: new Date("2026-11-20T10:30:00Z"), hostname: "web-1", remote: "198.51.100.7", decoy: "port:5432", kind: "decoy_port_touched", crumb: { kind: "network", level: 1 }, blocked: false },
			{ at: new Date("2026-11-20T10:31:00Z"), hostname: "web-1", remote: null, decoy: null, kind: "sensitive_file_read", crumb: null, blocked: false },
		]);
		expect(hostHits).toHaveLength(2);
		expect(hostHits[0]).toMatchObject({ surface: "host", client: "host:web-1", owner: host, level: 1 });
		const view = honeypotView([edgeHit({}), ...hostHits], new Map([[host, "web-1"]]));
		const actor = view.actors.find((a) => a.id === host)!;
		expect(actor).toMatchObject({ plantedOn: "web-1", crossLayer: true, hits: 2, maxLevel: 3, blocked: true });
		expect(actor.trail.map((s) => s.surface)).toEqual(["host", "web"]);
		// The plain port touch stays its own actor (no crumb owner).
		expect(view.actors.find((a) => a.id === "198.51.100.7")).toMatchObject({ crossLayer: false, plantedOn: null });
	});

	it("an Edge-served credential tried on a host joins that client's trail", () => {
		const client = "5330e5f83644";
		const hostHits = hostCrumbHits([{ at: new Date("2026-11-20T11:30:00Z"), hostname: "db-1", remote: "198.51.100.9", decoy: "port:5432", kind: "decoy_port_touched", crumb: { kind: "credential", state: "grace", owner: client, foreign: true, level: 3 }, blocked: false }]);
		const view = honeypotView([edgeHit({ owner: client, foreign: false, level: 2, kind: "path" }), ...hostHits]);
		expect(view.actors).toHaveLength(1);
		expect(view.actors[0]).toMatchObject({ id: client, crossLayer: true, linked: true, plantedOn: null });
	});
});
