/**
 * @jest-environment node
 *
 * SHIELD: enforcement coverage — the model. When a device is silent (a day
 * for computers and browsers, 15 minutes for an AI proxy), what a computer's
 * hook report means, how devices become people, and what reads as a removal.
 */
import {
	SILENT_AFTER_MS,
	buildCoverage,
	deviceState,
	hookReportOf,
	hookState,
	hookTransition,
	parseVendorList,
	personKeys,
	type CoverageDeviceInput,
} from "@/lib/platform/collector/coverage";

const NOW = Date.parse("2026-10-20T12:00:00Z");
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW - ms);

let n = 0;
const device = (over: Partial<CoverageDeviceInput>): CoverageDeviceInput => ({
	id: `dev_${++n}`,
	kind: "machine",
	hostname: "JO-MBP",
	username: "jo",
	osType: "darwin",
	collectorVersion: "1.2.3",
	enrolledAt: ago(30 * 24 * HOUR),
	lastSeenAt: ago(10 * 60_000),
	codingAgents: [],
	codingHooks: [],
	codingHooksReportedAt: null,
	...over,
});

describe("deviceState", () => {
	it("is silent only past each kind's threshold", () => {
		expect(deviceState("machine", ago(23 * HOUR), NOW)).toBe("active");
		expect(deviceState("machine", ago(SILENT_AFTER_MS.machine + 1), NOW)).toBe("silent");
		expect(deviceState("browser", ago(12 * HOUR), NOW)).toBe("active");
		expect(deviceState("proxy", ago(10 * 60_000), NOW)).toBe("active");
		expect(deviceState("proxy", ago(16 * 60_000), NOW)).toBe("silent");
	});

	it("is never seen without a last-seen time, or with one that does not parse", () => {
		expect(deviceState("machine", null, NOW)).toBe("never");
		expect(deviceState("machine", "not a date", NOW)).toBe("never");
	});
});

describe("hookState", () => {
	it("tells unreported, no agents, covered and missing apart", () => {
		expect(hookState({ codingAgents: ["cursor"], codingHooks: [], codingHooksReportedAt: null })).toEqual({ state: "unknown", missing: [] });
		expect(hookState({ codingAgents: [], codingHooks: [], codingHooksReportedAt: ago(HOUR) })).toEqual({ state: "none", missing: [] });
		expect(hookState({ codingAgents: ["claude-code"], codingHooks: ["claude-code", "codex"], codingHooksReportedAt: ago(HOUR) }).state).toBe("covered");
		expect(hookState({ codingAgents: ["claude-code", "cursor"], codingHooks: ["claude-code"], codingHooksReportedAt: ago(HOUR) })).toEqual({ state: "missing", missing: ["cursor"] });
	});
});

describe("personKeys", () => {
	it("joins an OS account to the one email that shares its name, or to what the directory says", () => {
		const keys = personKeys(["jo", "jo@acme.example", "CONTOSO\\sam", "Sam.Lee@acme.example", "ana"], new Map([["CONTOSO\\sam", "Sam.Lee@acme.example"]]));
		expect(keys.get("jo")).toBe("jo@acme.example");
		expect(keys.get("CONTOSO\\sam")).toBe("sam.lee@acme.example");
		expect(keys.get("Sam.Lee@acme.example")).toBe("sam.lee@acme.example");
		expect(keys.get("ana")).toBe("ana");
	});

	it("does not guess when two emails share the account's name", () => {
		const keys = personKeys(["jo", "jo@acme.example", "jo@other.example"]);
		expect(keys.get("jo")).toBe("jo");
	});
});

describe("buildCoverage", () => {
	it("marks people covered, partial, silent and never seen", () => {
		const report = buildCoverage(
			[
				// Covered: computer and browser both reporting, hooks in.
				device({ username: "jo", codingAgents: ["claude-code"], codingHooks: ["claude-code"], codingHooksReportedAt: ago(HOUR) }),
				device({ kind: "browser", hostname: "browser:a", username: "jo@acme.example" }),
				// Partial: no browser extension.
				device({ username: "ana", hostname: "ANA-PC" }),
				// Partial: both reporting, but a coding agent without hooks.
				device({ username: "kim", hostname: "KIM", codingAgents: ["cursor"], codingHooks: [], codingHooksReportedAt: ago(HOUR) }),
				device({ kind: "browser", hostname: "browser:k", username: "kim@acme.example" }),
				// Silent: both quiet for two days.
				device({ username: "lee", hostname: "LEE", lastSeenAt: ago(48 * HOUR) }),
				device({ kind: "browser", hostname: "browser:l", username: "lee@acme.example", lastSeenAt: ago(48 * HOUR) }),
				// Never seen.
				device({ username: "max", hostname: "MAX", lastSeenAt: null }),
				// A proxy counts as a device, not toward anyone.
				device({ kind: "proxy", hostname: "proxy:edge", username: "svc", lastSeenAt: ago(30 * 60_000) }),
			],
			NOW
		);
		const by = Object.fromEntries(report.people.map((p) => [p.name, p]));
		expect(by["jo@acme.example"]).toMatchObject({ state: "covered", machine: "active", browser: "active", hooks: "covered", gaps: [], names: ["jo", "jo@acme.example"] });
		expect(by.ana).toMatchObject({ state: "partial", browser: "none", gaps: ["no_browser"] });
		expect(by["kim@acme.example"]).toMatchObject({ state: "partial", hooks: "missing", gaps: ["hooks_missing"] });
		expect(by["lee@acme.example"]).toMatchObject({ state: "silent", gaps: ["machine_silent", "browser_silent"] });
		expect(by.max).toMatchObject({ state: "never" });
		expect(by.svc).toBeUndefined();
		expect(report.summary.people).toEqual({ covered: 1, partial: 2, silent: 1, never: 1 });
		expect(report.summary.devices.proxy).toEqual({ active: 0, silent: 1, never: 0 });
		expect(report.summary.hooksMissing).toBe(1);
		// Gaps first.
		expect(report.people[0].state).toBe("never");
		expect(report.devices[0].state).toBe("silent");
	});

	it("takes a person's best device of each kind", () => {
		const report = buildCoverage(
			[device({ username: "jo", lastSeenAt: ago(72 * HOUR) }), device({ username: "jo", hostname: "JO-NEW" }), device({ kind: "browser", hostname: "browser:a", username: "jo" })],
			NOW
		);
		expect(report.people).toHaveLength(1);
		expect(report.people[0]).toMatchObject({ state: "covered", devices: 3 });
	});

	// SHIELD: ide — the VS Code extension is its own kind, never a computer.
	it("counts an IDE extension as its own device, not as the person's computer", () => {
		const report = buildCoverage([device({ kind: "ide", hostname: "ide:jo", username: "jo" }), device({ kind: "browser", hostname: "browser:a", username: "jo" })], NOW);
		expect(report.people[0]).toMatchObject({ state: "partial", machine: "none", gaps: ["no_machine"] });
		expect(report.summary.devices.ide).toEqual({ active: 1, silent: 0, never: 0 });
		expect(report.summary.devices.machine).toEqual({ active: 0, silent: 0, never: 0 });
		expect(deviceState("ide", ago(12 * HOUR), NOW)).toBe("active");
	});
});

describe("hook reports", () => {
	const heartbeat = (attrs: Record<string, unknown>) => ({ name: "shield360.collector.heartbeat", attrs });

	it("reads the last heartbeat that carries hook state, and nothing else", () => {
		expect(hookReportOf([{ name: "shield360.collector.usage", attrs: {} }, heartbeat({ "shield360.collector.mode": "watch" })])).toBeNull();
		expect(
			hookReportOf([
				heartbeat({ "shield360.coding.hooks.detected": "cursor", "shield360.coding.hooks.installed": "" }),
				heartbeat({ "shield360.coding.hooks.detected": "cursor,claude-code", "shield360.coding.hooks.installed": "claude-code", "shield360.coding.hooks.restored": "cursor" }),
			])
		).toEqual({ detected: ["claude-code", "cursor"], installed: ["claude-code"], restored: ["cursor"] });
	});

	it("keeps only names shaped like vendors", () => {
		expect(parseVendorList("Cursor, ../etc,claude-code,,x'; DROP")).toEqual(["claude-code", "cursor"]);
		expect(parseVendorList(42)).toEqual([]);
	});

	it("reads a gap as a removal only for an agent that was hooked before", () => {
		// A new agent without hooks (auto-install off): not a removal.
		expect(hookTransition([], { detected: ["cursor"], installed: [], restored: [] })).toEqual({ ever: [], removed: [], restored: [] });
		// Hooks taken out of an agent still installed.
		expect(hookTransition(["cursor"], { detected: ["cursor"], installed: [], restored: [] })).toEqual({ ever: ["cursor"], removed: ["cursor"], restored: [] });
		// The agent itself uninstalled: not tampering.
		expect(hookTransition(["cursor"], { detected: [], installed: [], restored: [] }).removed).toEqual([]);
		// Put back by the hourly pass: restored, and a first install is not.
		expect(hookTransition(["cursor"], { detected: ["cursor", "codex"], installed: ["cursor", "codex"], restored: ["cursor", "codex"] })).toEqual({
			ever: ["codex", "cursor"],
			removed: [],
			restored: ["cursor"],
		});
	});
});
