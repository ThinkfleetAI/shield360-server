/**
 * SHIELD: AI app prompt checks — the WAF tab lists every route they run on,
 * including routes set only in Edge's own file (as production's are), from
 * the mode Edge 1.0.11+ reports in its heartbeat.
 */
import { aiAppChecks, edgeOlderThanAiAppReport } from "@/lib/platform/edge/ai-app-status";
import { parseEdgeHeartbeat, type EdgeInstanceRow, type EdgeRoute } from "@/lib/platform/edge/store";

const instance = (routes: EdgeRoute[], over: Partial<EdgeInstanceRow> = {}): EdgeInstanceRow =>
	({ id: "i", deviceId: "d", name: "edge-1", version: "1.0.11", health: "ok", policyVersion: "", routes, counters: {}, enrolledAt: "", lastSeenAt: "2026-11-09T12:00:00Z", revokedAt: null, status: "active", ...over }) as EdgeInstanceRow;
const consoleAiApp = (enabled: boolean | null, mode: "monitor" | "block" | null) => ({ aiApp: { enabled, mode, promptFields: [], injection: null, sensitiveData: null, maxPromptChars: null } });

describe("aiAppChecks", () => {
	it("lists routes set only in Edge's file, and leaves out routes with checks off", () => {
		const { rows, olderEdge } = aiAppChecks([instance([{ name: "ispector-app", ai: false, aiApp: "monitor" }, { name: "docs", ai: false, aiApp: "off" }])], {});
		expect(olderEdge).toBe(false);
		expect(rows).toEqual([{ route: "ispector-app", mode: "monitor", setIn: "edge_file", instances: 1, mismatch: false }]);
	});

	it("says where a console choice came from, and when instances disagree", () => {
		const { rows } = aiAppChecks(
			[instance([{ name: "chat", ai: false, aiApp: "block" }], { lastSeenAt: "2026-11-09T12:00:00Z" }), instance([{ name: "chat", ai: false, aiApp: "monitor" }], { id: "j", lastSeenAt: "2026-11-09T11:00:00Z" })],
			{ chat: consoleAiApp(true, "block") }
		);
		expect(rows).toEqual([{ route: "chat", mode: "block", setIn: "console", instances: 2, mismatch: true }]);
	});

	it("shows a console choice no instance has reported yet, and flags an older Edge", () => {
		const { rows, olderEdge } = aiAppChecks([instance([{ name: "chat", ai: false }], { version: "1.0.10" })], { chat: consoleAiApp(true, "monitor") });
		expect(olderEdge).toBe(true);
		expect(rows).toEqual([{ route: "chat", mode: null, setIn: "console", instances: 0, mismatch: false }]);
	});

	// SHIELD: Edge WAF sub-tabs — the upgrade note only for an instance that says it runs an older Edge.
	it("does not call an Edge older when it reports a current version, or when only an old silent instance is older", () => {
		const current = instance([{ name: "chat", ai: true }], { version: "1.1.4" });
		expect(aiAppChecks([current], {}).olderEdge).toBe(false);
		const dead = instance([{ name: "chat", ai: false }], { id: "old", version: "1.0.4", status: "stale", lastSeenAt: "2026-01-01T00:00:00Z" });
		expect(aiAppChecks([current, dead], {}).olderEdge).toBe(false);
		expect(aiAppChecks([instance([{ name: "chat", ai: false }], { version: "" })], {}).olderEdge).toBe(false);
	});

	it("compares versions as numbers", () => {
		expect(edgeOlderThanAiAppReport("1.0.10")).toBe(true);
		expect(edgeOlderThanAiAppReport("v0.9.0")).toBe(true);
		expect(edgeOlderThanAiAppReport("1.0.11")).toBe(false);
		expect(edgeOlderThanAiAppReport("1.1.4")).toBe(false);
		expect(edgeOlderThanAiAppReport("1.0.100")).toBe(false);
		expect(edgeOlderThanAiAppReport("dev")).toBe(false);
	});

	it("ignores revoked instances", () => {
		expect(aiAppChecks([instance([{ name: "chat", ai: false, aiApp: "block" }], { revokedAt: "2026-11-01T00:00:00Z" })], {}).rows).toEqual([]);
	});
});

describe("the heartbeat", () => {
	const beat = (aiApp: unknown) => parseEdgeHeartbeat({ version: "1.0.11", health: "ok", routes: [{ name: "chat", ai: false, aiApp }] });

	it("keeps a known mode, and is unchanged for an older Edge", () => {
		expect(beat("block")?.routes[0]).toEqual({ name: "chat", ai: false, aiApp: "block" });
		expect(parseEdgeHeartbeat({ version: "1.0.10", routes: [{ name: "chat", ai: false }] })?.routes[0]).toEqual({ name: "chat", ai: false });
	});

	it("refuses an unknown mode", () => {
		expect(beat("strict")).toBeNull();
		expect(beat(1)).toBeNull();
	});
});

// SHIELD: identity-aware access — the edition Edge reports, so a sign-in rule can say it needs the commercial build.
describe("heartbeat edition", () => {
	const beat = { version: "1.1.0", health: "ok", routes: [] };
	it("keeps community or commercial, drops nothing else", () => {
		expect(parseEdgeHeartbeat({ ...beat, edition: "commercial" })?.edition).toBe("commercial");
		expect(parseEdgeHeartbeat({ ...beat, edition: "community" })?.edition).toBe("community");
		expect(parseEdgeHeartbeat(beat)).not.toHaveProperty("edition");
		expect(parseEdgeHeartbeat({ ...beat, edition: "enterprise" })).toBeNull();
	});
});
