// SHIELD: enforcement coverage — which enforcement points report in, per
// device and per person.
//
// "Every AI request is governed" holds only while the clients that govern
// them are running. There are three, each enrolled as a CollectorDevice:
//
//   machine   the desktop collector, which also installs and reports the
//             coding-agent hooks (cli/internal/collector/hooks_report.go)
//   browser   the browser extension, one per browser profile
//   proxy     the AI proxy, shared by many people
//
// Every authenticated call a client makes refreshes its device's lastSeenAt
// (authenticateCollector, at most once a minute), so lastSeenAt is when the
// client last reached the platform. How long a quiet spell means "gone"
// follows from how often each client calls in:
//
//   machine   activity every 5 minutes, policy every 15, a heartbeat hourly,
//             while the computer is awake (cli/internal/collector/watch.go)
//   browser   a policy check-in every 15 minutes while the browser is open
//             (extension/src/background, POLICY_PERIOD_MIN)
//   proxy     a heartbeat every minute (cli/internal/proxy/status.go)
//
// A laptop shut overnight misses every call for twelve hours or more, so a
// computer or a browser is silent only after a full day without one — the
// same day the Computer page already uses for the extension. A proxy is a
// server: fifteen missed heartbeats in a row is an outage.
//
// A person is a name on the devices: the OS account the collector runs as,
// or the email of the browser profile. The two name one person when the
// directory maps the account to that email, or when the account is the
// email's local part and no other email shares it.
//
// Pure functions: safe to import from client code.

// SHIELD: ide — the VS Code extension (ide/vscode). It reports on its own and
// is not a computer: it never counts towards a person's computer coverage.
export type CoverageKind = "machine" | "browser" | "proxy" | "ide";

const HOUR_MS = 3_600_000;

/** No call to the platform for this long reads as a silent enforcement point. */
export const SILENT_AFTER_MS: Record<CoverageKind, number> = {
	machine: 24 * HOUR_MS,
	browser: 24 * HOUR_MS,
	proxy: 15 * 60_000,
	// A policy check-in every 15 minutes while the editor is open.
	ide: 24 * HOUR_MS,
};

/**
 * Devices silent this much longer than their threshold when first noticed are
 * not alerted on: they were gone before anyone was watching (a machine
 * retired months ago), and an alert for each would bury the real ones. They
 * still show as silent on the Coverage page.
 */
export const ALERT_LOOKBACK_MS = 7 * 24 * HOUR_MS;

export type DeviceState = "active" | "silent" | "never";

/**
 * Coding-agent hooks on one computer, as its collector last reported them:
 * covered (every agent found has the hooks), missing (one or more do not),
 * none (no supported agent on it), unknown (the collector has not said: an
 * older version, or one running as a service).
 */
export type HookState = "covered" | "missing" | "none" | "unknown";

export type CoverageDeviceInput = {
	id: string;
	kind: CoverageKind;
	hostname: string;
	username: string;
	osType: string;
	collectorVersion: string;
	enrolledAt: Date | string;
	lastSeenAt: Date | string | null;
	codingAgents: string[];
	codingHooks: string[];
	codingHooksReportedAt: Date | string | null;
};

export type CoverageDevice = {
	id: string;
	kind: CoverageKind;
	hostname: string;
	username: string;
	osType: string;
	collectorVersion: string;
	lastSeenAt: string | null;
	state: DeviceState;
	/** Machines only; null for browsers and proxies. */
	hooks: HookState | null;
	codingAgents: string[];
	/** Agents found on the machine without Shield360's hooks. */
	hooksMissing: string[];
	hooksReportedAt: string | null;
};

/** covered: computer and browser both active (and every coding agent hooked). */
export type PersonState = "covered" | "partial" | "silent" | "never";

export type CoveragePerson = {
	/** The name shown: the email when one is known, else the OS account. */
	name: string;
	/** Every name the person's devices report. */
	names: string[];
	state: PersonState;
	machine: DeviceState | "none";
	browser: DeviceState | "none";
	hooks: HookState | null;
	/** What keeps the person from covered, as stable codes for the screen. */
	gaps: CoverageGap[];
	lastSeenAt: string | null;
	devices: number;
};

export type CoverageGap = "no_machine" | "machine_silent" | "no_browser" | "browser_silent" | "hooks_missing";

export type CoverageSummary = {
	people: Record<PersonState, number>;
	devices: Record<CoverageKind, Record<DeviceState, number>>;
	hooksMissing: number;
};

export type CoverageReport = {
	people: CoveragePerson[];
	devices: CoverageDevice[];
	summary: CoverageSummary;
	generatedAt: string;
};

const iso = (value: Date | string | null | undefined): string | null => {
	if (!value) return null;
	const at = new Date(value);
	return Number.isNaN(at.getTime()) ? null : at.toISOString();
};

/** active, silent past its kind's threshold, or never reported. */
export function deviceState(kind: CoverageKind, lastSeenAt: Date | string | null | undefined, now: number): DeviceState {
	const seen = lastSeenAt ? new Date(lastSeenAt).getTime() : NaN;
	if (!Number.isFinite(seen)) return "never";
	return now - seen > SILENT_AFTER_MS[kind] ? "silent" : "active";
}

/** The agents found that have no hooks, and the machine's hook state. */
export function hookState(device: Pick<CoverageDeviceInput, "codingAgents" | "codingHooks" | "codingHooksReportedAt">): { state: HookState; missing: string[] } {
	if (!device.codingHooksReportedAt) return { state: "unknown", missing: [] };
	if (!device.codingAgents.length) return { state: "none", missing: [] };
	const hooked = new Set(device.codingHooks);
	const missing = device.codingAgents.filter((agent) => !hooked.has(agent));
	return { state: missing.length ? "missing" : "covered", missing };
}

export function toCoverageDevice(device: CoverageDeviceInput, now: number): CoverageDevice {
	const hooks = device.kind === "machine" ? hookState(device) : null;
	return {
		id: device.id,
		kind: device.kind,
		hostname: device.hostname,
		username: device.username,
		osType: device.osType,
		collectorVersion: device.collectorVersion,
		lastSeenAt: iso(device.lastSeenAt),
		state: deviceState(device.kind, device.lastSeenAt, now),
		hooks: hooks?.state ?? null,
		codingAgents: device.codingAgents,
		hooksMissing: hooks?.missing ?? [],
		hooksReportedAt: iso(device.codingHooksReportedAt),
	};
}

const lower = (value: string) => value.trim().toLowerCase();
/** "CONTOSO\\rrader" → "rrader". */
const accountOf = (value: string) => {
	const v = lower(value);
	const slash = v.lastIndexOf("\\");
	return slash >= 0 ? v.slice(slash + 1) : v;
};

/**
 * The key each reported name is grouped under. `directory` maps an OS
 * account to its sign-in email where the identity directory knows it.
 */
export function personKeys(names: string[], directory: Map<string, string> = new Map()): Map<string, string> {
	const out = new Map<string, string>();
	const emails = Array.from(new Set(names.map(lower).filter((n) => n.includes("@"))));
	const byLocalPart = new Map<string, string[]>();
	for (const email of emails) {
		const local = email.split("@")[0];
		const list = byLocalPart.get(local);
		if (list) list.push(email);
		else byLocalPart.set(local, [email]);
	}
	for (const name of names) {
		const value = lower(name);
		if (!value || value.includes("@")) {
			out.set(name, value);
			continue;
		}
		const account = accountOf(value);
		const mapped = lower(directory.get(name) || directory.get(account) || "");
		if (mapped.includes("@")) {
			out.set(name, mapped);
			continue;
		}
		// Only an unambiguous local part: two people called r.smith@ at two
		// domains are not this account.
		const candidates = byLocalPart.get(account) ?? [];
		out.set(name, candidates.length === 1 ? candidates[0] : account);
	}
	return out;
}

const STATE_RANK: Record<DeviceState, number> = { active: 0, silent: 1, never: 2 };

/** The best state among a person's devices of one kind; none when they have none. */
function bestOf(devices: CoverageDevice[], kind: CoverageKind): DeviceState | "none" {
	const states = devices.filter((d) => d.kind === kind).map((d) => d.state);
	if (!states.length) return "none";
	return states.sort((a, b) => STATE_RANK[a] - STATE_RANK[b])[0];
}

export function personCoverage(name: string, names: string[], devices: CoverageDevice[]): CoveragePerson {
	const machine = bestOf(devices, "machine");
	const browser = bestOf(devices, "browser");
	// Hooks on the computers that are reporting: a silent one says nothing current.
	const live = devices.filter((d) => d.kind === "machine" && d.state === "active" && d.hooks);
	const hooks: HookState | null = !live.length
		? null
		: live.some((d) => d.hooks === "missing")
			? "missing"
			: live.some((d) => d.hooks === "covered")
				? "covered"
				: live.some((d) => d.hooks === "none")
					? "none"
					: "unknown";

	const gaps: CoverageGap[] = [];
	if (machine === "none") gaps.push("no_machine");
	else if (machine !== "active") gaps.push("machine_silent");
	if (browser === "none") gaps.push("no_browser");
	else if (browser !== "active") gaps.push("browser_silent");
	if (hooks === "missing") gaps.push("hooks_missing");

	const states = [machine, browser].filter((s): s is DeviceState => s !== "none");
	const state: PersonState = !gaps.length
		? "covered"
		: states.includes("active")
			? "partial"
			: states.includes("silent")
				? "silent"
				: "never";
	const seen = devices.map((d) => d.lastSeenAt).filter((v): v is string => !!v).sort();
	return {
		name,
		names,
		state,
		machine,
		browser,
		hooks,
		gaps,
		lastSeenAt: seen[seen.length - 1] ?? null,
		devices: devices.length,
	};
}

const PERSON_ORDER: Record<PersonState, number> = { never: 0, silent: 1, partial: 2, covered: 3 };
const DEVICE_ORDER: Record<DeviceState, number> = { silent: 0, never: 1, active: 2 };

/**
 * The environment's coverage, from its enrolled (not revoked) devices.
 * Proxies serve many people, so they count as devices and not toward anyone.
 */
export function buildCoverage(inputs: CoverageDeviceInput[], now: number, directory: Map<string, string> = new Map()): CoverageReport {
	const devices = inputs.map((d) => toCoverageDevice(d, now));
	const personal = devices.filter((d) => d.kind !== "proxy" && d.username.trim());
	const keys = personKeys(Array.from(new Set(personal.map((d) => d.username))), directory);
	const groups = new Map<string, CoverageDevice[]>();
	for (const device of personal) {
		const key = keys.get(device.username) || lower(device.username);
		const list = groups.get(key);
		if (list) list.push(device);
		else groups.set(key, [device]);
	}
	const people = Array.from(groups.entries()).map(([key, list]) => {
		const names = Array.from(new Set(list.map((d) => d.username))).sort();
		// The email when the person has one, so the row reads as a person.
		const name = names.find((n) => n.includes("@")) || (key.includes("@") ? key : names[0]);
		return personCoverage(name, names, list);
	});
	people.sort((a, b) => PERSON_ORDER[a.state] - PERSON_ORDER[b.state] || a.name.localeCompare(b.name));
	devices.sort((a, b) => DEVICE_ORDER[a.state] - DEVICE_ORDER[b.state] || (a.lastSeenAt ?? "").localeCompare(b.lastSeenAt ?? "") || a.hostname.localeCompare(b.hostname));

	const zero = (): Record<DeviceState, number> => ({ active: 0, silent: 0, never: 0 });
	const summary: CoverageSummary = {
		people: { covered: 0, partial: 0, silent: 0, never: 0 },
		devices: { machine: zero(), browser: zero(), proxy: zero(), ide: zero() },
		hooksMissing: devices.filter((d) => d.state === "active" && d.hooks === "missing").length,
	};
	for (const p of people) summary.people[p.state] += 1;
	for (const d of devices) summary.devices[d.kind][d.state] += 1;
	return { people, devices, summary, generatedAt: new Date(now).toISOString() };
}

// ---------------------------------------------------------------- hook reports

export const HOOK_ATTRS = {
	detected: "shield360.coding.hooks.detected",
	installed: "shield360.coding.hooks.installed",
	restored: "shield360.coding.hooks.restored",
} as const;

export const HEARTBEAT_EVENT = "shield360.collector.heartbeat";

const VENDOR = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAX_VENDORS = 16;

/** A comma-separated vendor list as sent; anything not shaped like a vendor name is dropped. */
export function parseVendorList(value: unknown): string[] {
	if (typeof value !== "string") return [];
	const out = new Set<string>();
	for (const part of value.slice(0, 1024).split(",")) {
		const vendor = part.trim().toLowerCase();
		if (VENDOR.test(vendor)) out.add(vendor);
		if (out.size >= MAX_VENDORS) break;
	}
	return Array.from(out).sort();
}

export type HookReport = { detected: string[]; installed: string[]; restored: string[] };

/**
 * The hook state in the last heartbeat of a batch, or null when no heartbeat
 * in it carries one (a collector from before hook reporting, or one running
 * elevated, leaves the attributes out).
 */
export function hookReportOf(events: unknown[]): HookReport | null {
	let report: HookReport | null = null;
	for (const raw of events) {
		const event = (raw || {}) as { name?: unknown; attrs?: unknown };
		if (event.name !== HEARTBEAT_EVENT || !event.attrs || typeof event.attrs !== "object") continue;
		const attrs = event.attrs as Record<string, unknown>;
		if (typeof attrs[HOOK_ATTRS.detected] !== "string" || typeof attrs[HOOK_ATTRS.installed] !== "string") continue;
		report = {
			detected: parseVendorList(attrs[HOOK_ATTRS.detected]),
			installed: parseVendorList(attrs[HOOK_ATTRS.installed]),
			restored: parseVendorList(attrs[HOOK_ATTRS.restored]),
		};
	}
	return report;
}

export type HookTransition = {
	ever: string[];
	/** Agents still on the machine whose hooks were seen before and are gone now. */
	removed: string[];
	/** Agents whose hooks were seen before, went, and the collector put back. */
	restored: string[];
};

/**
 * What one report means against what the device reported before. A gap in an
 * agent never hooked here is not a removal (auto-install may be off, or the
 * agent is new); a gap in one that was is.
 */
export function hookTransition(previousEver: string[], report: HookReport): HookTransition {
	const before = new Set(previousEver);
	const installed = new Set(report.installed);
	const removed = report.detected.filter((agent) => before.has(agent) && !installed.has(agent));
	const restored = report.restored.filter((agent) => before.has(agent));
	const ever = Array.from(new Set([...previousEver, ...report.installed])).sort();
	return { ever, removed, restored };
}
