// SHIELD: OpenShell enforcement — an environment's delivery target: whether
// its collectors deliver the translated policy to OpenShell, and how. Pure:
// the settings screen validates with it and the route validates again.
//
//   sandboxes  each running sandbox's own policy (`openshell policy set <name>
//              --wait`): network rules change live, provider credential rules
//              stay, filesystem and Landlock apply when a sandbox is created
//   global     the gateway's global policy (`openshell policy set --global`):
//              every sandbox on the gateway, provider rules included, is held
//              to exactly this policy and cannot change its own
//   file       only written, for `openshell sandbox create --policy` and images
//
// Names only. A gateway is the name the OpenShell CLI on the collector's
// machine knows it by; its endpoint and credentials stay in the CLI's own
// configuration, never in Shield360.

export const DELIVERY_MODES = ["sandboxes", "global", "file"] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];

export type OpenShellTarget = {
	enabled: boolean;
	delivery: DeliveryMode;
	/** For `sandboxes`: the sandboxes to deliver to; empty means every running sandbox. */
	sandboxes: string[];
	/** The CLI gateway name; empty means the CLI's active gateway. */
	gateway: string;
};

export const DEFAULT_OPENSHELL_TARGET: Readonly<OpenShellTarget> = Object.freeze({ enabled: false, delivery: "sandboxes", sandboxes: [], gateway: "" });

export const MAX_TARGET_SANDBOXES = 100;
/** Sandbox and gateway names as OpenShell accepts them on its command line. */
const NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]{0,62})$/;

export type TargetError = "not_object" | "unknown_field" | "invalid_enabled" | "invalid_delivery" | "invalid_sandboxes" | "too_many_sandboxes" | "invalid_gateway";

export const isDeliveryMode = (value: unknown): value is DeliveryMode => typeof value === "string" && (DELIVERY_MODES as readonly string[]).includes(value);

const FIELDS = new Set(["enabled", "delivery", "sandboxes", "gateway"]);

/** A target from a request: every field optional (the stored value stays), nothing unknown. */
export function parseOpenShellTarget(input: unknown, current: OpenShellTarget = DEFAULT_OPENSHELL_TARGET): { ok: true; target: OpenShellTarget } | { ok: false; error: TargetError } {
	if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "not_object" };
	const body = input as Record<string, unknown>;
	if (Object.keys(body).some((key) => !FIELDS.has(key))) return { ok: false, error: "unknown_field" };
	const out: OpenShellTarget = { ...current, sandboxes: [...current.sandboxes] };
	if (body.enabled !== undefined) {
		if (typeof body.enabled !== "boolean") return { ok: false, error: "invalid_enabled" };
		out.enabled = body.enabled;
	}
	if (body.delivery !== undefined) {
		if (!isDeliveryMode(body.delivery)) return { ok: false, error: "invalid_delivery" };
		out.delivery = body.delivery;
	}
	if (body.sandboxes !== undefined) {
		if (!Array.isArray(body.sandboxes)) return { ok: false, error: "invalid_sandboxes" };
		if (body.sandboxes.length > MAX_TARGET_SANDBOXES) return { ok: false, error: "too_many_sandboxes" };
		const names = new Set<string>();
		for (const raw of body.sandboxes) {
			const name = typeof raw === "string" ? raw.trim() : "";
			if (!NAME.test(name)) return { ok: false, error: "invalid_sandboxes" };
			names.add(name);
		}
		out.sandboxes = Array.from(names).sort();
	}
	if (body.gateway !== undefined) {
		const gateway = typeof body.gateway === "string" ? body.gateway.trim() : null;
		if (gateway === null || (gateway !== "" && !NAME.test(gateway))) return { ok: false, error: "invalid_gateway" };
		out.gateway = gateway;
	}
	return { ok: true, target: out };
}

/** A target as stored: anything unrecognised reads as off (nothing is delivered on a damaged row). */
export function storedOpenShellTarget(row: { enabled: boolean; delivery: string; sandboxes: string[]; gateway: string } | null | undefined): OpenShellTarget {
	if (!row) return { ...DEFAULT_OPENSHELL_TARGET, sandboxes: [] };
	const parsed = parseOpenShellTarget({ enabled: row.enabled, delivery: row.delivery, sandboxes: row.sandboxes ?? [], gateway: row.gateway ?? "" });
	return parsed.ok ? parsed.target : { ...DEFAULT_OPENSHELL_TARGET, sandboxes: [] };
}

// ---------------------------------------------------------------- delivery reports

export const DELIVERY_STATES = ["applied", "unchanged", "partial", "failed", "refused"] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];
export const SANDBOX_STATES = ["applied", "unchanged", "pending_restart", "failed", "skipped"] as const;
export type SandboxState = (typeof SANDBOX_STATES)[number];

export type SandboxResult = { name: string; state: SandboxState; error: string };

/** What a collector reports after a delivery. Hashes, versions, names and errors; never a credential. */
export type DeliveryReport = {
	gateway: string;
	mode: DeliveryMode;
	state: DeliveryState;
	policyHash: string;
	translatorVersion: string;
	organisationVersion: number | null;
	environmentVersion: number | null;
	sandboxes: SandboxResult[];
	error: string;
	openshellVersion: string;
	appliedAt: string | null;
};

const HASH = /^([a-f0-9]{64})?$/;
const VERSION_TEXT = /^[A-Za-z0-9._+ -]{0,64}$/;
const MAX_ERROR = 500;
const MAX_REPORT_SANDBOXES = 200;

/**
 * The error text a collector sends, trimmed and with anything shaped like a
 * credential (bearer values, key=value secrets, long tokens) masked: an
 * OpenShell error can echo a header or an environment line back.
 */
export function scrubDeliveryError(raw: unknown): string {
	const text = Array.from(typeof raw === "string" ? raw.slice(0, 4 * MAX_ERROR) : "")
		.map((c) => {
			const code = c.charCodeAt(0);
			return (code < 32 && c !== "\n" && c !== "\t") || code === 127 ? " " : c;
		})
		.join("");
	return text
		.replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]")
		.replace(/\b([A-Za-z_]*(?:token|secret|password|passwd|api[_-]?key|authorization|cookie)[A-Za-z_]*)\s*[=:]\s*("[^"]*"|'[^']*'|\S+)/gi, "$1=[redacted]")
		.replace(/\b[A-Za-z0-9+/_=-]{40,}\b/g, "[redacted]")
		.slice(0, MAX_ERROR)
		.trim();
}

const intOrNull = (value: unknown): number | null | undefined =>
	value === null || value === undefined ? null : typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;

/** A delivery report from a collector, or null when anything in it is malformed. */
export function parseDeliveryReport(input: unknown): DeliveryReport | null {
	if (!input || typeof input !== "object" || Array.isArray(input)) return null;
	const body = input as Record<string, unknown>;
	const gateway = typeof body.gateway === "string" ? body.gateway.trim() : "";
	if (gateway && !NAME.test(gateway)) return null;
	if (!isDeliveryMode(body.mode)) return null;
	if (typeof body.state !== "string" || !(DELIVERY_STATES as readonly string[]).includes(body.state)) return null;
	const policyHash = typeof body.policyHash === "string" ? body.policyHash : "";
	if (!HASH.test(policyHash)) return null;
	const translatorVersion = typeof body.translatorVersion === "string" ? body.translatorVersion : "";
	const openshellVersion = typeof body.openshellVersion === "string" ? body.openshellVersion.trim() : "";
	if (!VERSION_TEXT.test(translatorVersion) || !VERSION_TEXT.test(openshellVersion)) return null;
	const organisationVersion = intOrNull(body.organisationVersion);
	const environmentVersion = intOrNull(body.environmentVersion);
	if (organisationVersion === undefined || environmentVersion === undefined) return null;
	const rawSandboxes = body.sandboxes === undefined ? [] : body.sandboxes;
	if (!Array.isArray(rawSandboxes) || rawSandboxes.length > MAX_REPORT_SANDBOXES) return null;
	const sandboxes: SandboxResult[] = [];
	for (const item of rawSandboxes) {
		if (!item || typeof item !== "object") return null;
		const s = item as Record<string, unknown>;
		if (typeof s.name !== "string" || !NAME.test(s.name)) return null;
		if (typeof s.state !== "string" || !(SANDBOX_STATES as readonly string[]).includes(s.state)) return null;
		sandboxes.push({ name: s.name, state: s.state as SandboxState, error: scrubDeliveryError(s.error) });
	}
	let appliedAt: string | null = null;
	if (body.appliedAt !== undefined && body.appliedAt !== null) {
		const when = typeof body.appliedAt === "string" ? new Date(body.appliedAt) : null;
		if (!when || Number.isNaN(when.getTime())) return null;
		appliedAt = when.toISOString();
	}
	return {
		gateway,
		mode: body.mode,
		state: body.state as DeliveryState,
		policyHash,
		translatorVersion,
		organisationVersion,
		environmentVersion,
		sandboxes,
		error: scrubDeliveryError(body.error),
		openshellVersion,
		appliedAt,
	};
}
