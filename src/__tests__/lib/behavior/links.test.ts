import { findingLinks, findingRexHref, findingWindow } from "@/lib/behavior/links";

// SHIELD: behavior engine — where a finding's evidence lives.

const f = { id: "f1", signal: "error_log_rate" as const, entity: "demo-api", firstSeenAt: "2026-11-02T16:40:00Z", lastSeenAt: "2026-11-02T16:53:00Z" };
const now = new Date("2026-11-02T20:00:00Z");

it("spans an hour before it began to 15 minutes after it was last seen, never past now", () => {
	expect(findingWindow(f, now)).toEqual({ start: new Date("2026-11-02T15:40:00Z"), end: new Date("2026-11-02T17:08:00Z") });
	expect(findingWindow(f, new Date("2026-11-02T17:00:00Z")).end).toEqual(new Date("2026-11-02T17:00:00Z"));
});

it("links the app's logs first for a log signal, traces first for request signals", () => {
	const logs = findingLinks(f, now);
	expect(logs.primary).toBe("logs");
	const url = new URL(logs.logs, "http://x");
	expect(url.pathname).toBe("/logs");
	expect(Object.fromEntries(url.searchParams)).toEqual({ tr: "CUSTOM", ts: "2026-11-02T15:40:00.000Z", te: "2026-11-02T17:08:00.000Z", services: "demo-api" });
	expect(findingLinks({ ...f, signal: "latency_p95" as const }, now).primary).toBe("traces");
	expect(findingLinks({ ...f, signal: "log_pattern" as const }, now).primary).toBe("logs");
});

it("asks Rex about the finding and returns to it", () => {
	const url = new URL(findingRexHref(f, "Error logs spiked in demo-api"), "http://x");
	expect(url.pathname).toBe("/chat");
	expect(url.searchParams.get("prompt")).toContain("Error logs spiked in demo-api");
	expect(url.searchParams.get("from")).toBe("/telemetry/behavior?finding=f1");
});
