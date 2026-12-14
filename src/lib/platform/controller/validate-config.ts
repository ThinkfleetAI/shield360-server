import type {
	ControllerConfig,
	ExportConfig,
	DiscoveryConfig,
	PayloadExtractionConfig,
} from "@/types/controller";
// SHIELD: virtual patching, OS layer — runtime containment's poll config.
import {
	MAX_CONTAINMENT_LIST,
	MAX_CONTAINMENT_POLICIES,
	MAX_PROTECTED_PATHS,
	containmentTargetOf,
	isContainmentPath,
	isHostPattern,
	type ContainmentConfig,
	type WirePolicy,
} from "@/lib/security/os-layer/containment";

// Controller config is fetched by every controller instance and then EXECUTED
// by it (export endpoints, payload extractors, custom hosts, sdk_version). It is
// writable by any authenticated dashboard user, so we validate + sanitize it at
// the API ingress before persisting — a malformed or hostile config must never
// reach a poller. This mirrors the controller-side validation (defense in depth)
// and keeps the stored blob to a known, bounded shape.

const MAX_STR = 2048;
const MAX_HOSTS = 256;
const MAX_TARGETS = 512;
const MAX_HEADERS = 64;

// Same safe version grammar the controller enforces (PEP 440-ish): forbids
// whitespace/quotes/;|&$ etc. so it can never break out of a pip install arg.
const SDK_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

// C0 control characters + DEL. Stripped from every persisted string so they
// cannot corrupt downstream queries/storage or inject into env/unit files.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/g;

export class ConfigValidationError extends Error {}

function str(v: unknown, field: string): string {
	if (typeof v !== "string") {
		throw new ConfigValidationError(`${field} must be a string`);
	}
	if (v.length > MAX_STR) {
		throw new ConfigValidationError(`${field} exceeds ${MAX_STR} chars`);
	}
	return v.replace(CONTROL_CHARS_RE, "");
}

function optStr(v: unknown, field: string): string | undefined {
	if (v === undefined || v === null) return undefined;
	return str(v, field);
}

function bool(v: unknown): boolean {
	return v === true;
}

function sanitizeExport(raw: unknown): ExportConfig {
	const e = (raw ?? {}) as Record<string, unknown>;
	const headersRaw = (e.otlp_headers ?? {}) as Record<string, unknown>;
	const headers: Record<string, string> = {};
	for (const k of Object.keys(headersRaw).slice(0, MAX_HEADERS)) {
		headers[str(k, "otlp_headers key")] = str(headersRaw[k], `otlp_headers[${k}]`);
	}
	return {
		otlp_endpoint: optStr(e.otlp_endpoint, "export.otlp_endpoint") ?? "",
		otlp_headers: headers,
		otlp_protocol: optStr(e.otlp_protocol, "export.otlp_protocol") ?? "",
		otlp_traces_endpoint: optStr(e.otlp_traces_endpoint, "export.otlp_traces_endpoint"),
		otlp_metrics_endpoint: optStr(e.otlp_metrics_endpoint, "export.otlp_metrics_endpoint"),
		otlp_logs_endpoint: optStr(e.otlp_logs_endpoint, "export.otlp_logs_endpoint"),
	};
}

function sanitizeTargets(arr: unknown, field: string) {
	return (Array.isArray(arr) ? arr : []).slice(0, MAX_TARGETS).map((t) => {
		const o = (t ?? {}) as Record<string, unknown>;
		return {
			service_name: optStr(o.service_name, `${field}.service_name`),
			open_ports: optStr(o.open_ports, `${field}.open_ports`),
			exe_path: optStr(o.exe_path, `${field}.exe_path`),
			cmd_args: optStr(o.cmd_args, `${field}.cmd_args`),
		};
	});
}

function sanitizeK8sSelectors(arr: unknown) {
	return (Array.isArray(arr) ? arr : []).slice(0, MAX_TARGETS).map((s) => {
		const o = (s ?? {}) as Record<string, unknown>;
		return {
			namespace: optStr(o.namespace, "k8s.namespace"),
			deployment_name: optStr(o.deployment_name, "k8s.deployment_name"),
		};
	});
}

function sanitizeDiscovery(raw: unknown): DiscoveryConfig {
	const d = (raw ?? {}) as Record<string, unknown>;
	const k8s = d.kubernetes as Record<string, unknown> | undefined;
	return {
		auto_discover: bool(d.auto_discover),
		// SHIELD: service map from the host — off unless set to true.
		service_map: bool(d.service_map),
		// SHIELD: eBPF request telemetry — off unless set to true.
		ebpf_apm: bool(d.ebpf_apm),
		// SHIELD: OS package inventory — on unless set to false; left out when not said, so the controller keeps its default.
		...(typeof d.os_inventory === "boolean" ? { os_inventory: d.os_inventory } : {}),
		instrument: sanitizeTargets(d.instrument, "discovery.instrument"),
		exclude: sanitizeTargets(d.exclude, "discovery.exclude"),
		kubernetes: k8s
			? {
					enabled: optStr(k8s.enabled, "kubernetes.enabled") ?? "",
					instrument: sanitizeK8sSelectors(k8s.instrument),
					exclude: sanitizeK8sSelectors(k8s.exclude),
				}
			: undefined,
	};
}

function sanitizePayloadExtraction(raw: unknown): PayloadExtractionConfig {
	const p = (raw ?? {}) as Record<string, unknown>;
	return {
		openai: bool(p.openai),
		anthropic: bool(p.anthropic),
		gemini: bool(p.gemini),
		qwen: bool(p.qwen),
		bedrock: bool(p.bedrock),
		retrieval: bool(p.retrieval),
		custom: bool(p.custom),
		ollama: bool(p.ollama),
	};
}

/**
 * validateControllerConfig sanitizes an untrusted ControllerConfig payload into
 * a known, bounded shape. Throws ConfigValidationError on anything invalid.
 */
export function validateControllerConfig(raw: unknown): ControllerConfig {
	if (!raw || typeof raw !== "object") {
		throw new ConfigValidationError("config must be an object");
	}
	const c = raw as Record<string, unknown>;

	const customHosts = (Array.isArray(c.custom_llm_hosts) ? c.custom_llm_hosts : [])
		.slice(0, MAX_HOSTS)
		.map((h) => str(h, "custom_llm_hosts entry").trim())
		.filter(Boolean);

	let pollInterval: number | undefined;
	if (c.poll_interval_seconds !== undefined && c.poll_interval_seconds !== null) {
		const n = Number(c.poll_interval_seconds);
		if (!Number.isFinite(n) || n < 5 || n > 300) {
			throw new ConfigValidationError(
				"poll_interval_seconds must be a number between 5 and 300"
			);
		}
		pollInterval = Math.floor(n);
	}

	// sdk_version is not part of ControllerConfig but may ride along on some
	// payloads; if present, enforce the safe grammar here too.
	const sdkVersion = (c as Record<string, unknown>).sdk_version;
	if (typeof sdkVersion === "string" && sdkVersion !== "" && !SDK_VERSION_RE.test(sdkVersion)) {
		throw new ConfigValidationError("sdk_version is not a valid version string");
	}

	return {
		export: sanitizeExport(c.export),
		discovery: sanitizeDiscovery(c.discovery),
		payload_extraction: sanitizePayloadExtraction(c.payload_extraction),
		custom_llm_hosts: customHosts,
		environment: optStr(c.environment, "environment"),
		poll_interval_seconds: pollInterval,
	};
}

/**
 * SHIELD: virtual patching, OS layer — the runtime containment config a
 * controller gets on the poll (`containment`, apart from the stored config:
 * it is built from the environment's containment policies, which people
 * edit). The controller ENFORCES it (it may kill processes), so it is checked
 * here before it leaves, and again by the controller (internal/containment
 * ParsePolicies): known keys only, a valid target and mode, absolute clean
 * paths without globs, `ip:port` patterns, an RFC 3339 learning end, and
 * every list within the controller's caps. Throws ConfigValidationError.
 */
export function validateContainmentConfig(raw: unknown): ContainmentConfig {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new ConfigValidationError("containment must be an object");
	}
	const policies = (raw as Record<string, unknown>).policies;
	if (!Array.isArray(policies)) throw new ConfigValidationError("containment.policies must be an array");
	if (policies.length > MAX_CONTAINMENT_POLICIES) {
		throw new ConfigValidationError(`containment.policies exceeds ${MAX_CONTAINMENT_POLICIES}`);
	}
	const seen = new Set<string>();
	const list = (v: unknown, field: string, ok: (s: unknown) => boolean, max: number): string[] => {
		if (!Array.isArray(v)) throw new ConfigValidationError(`${field} must be an array`);
		if (v.length > max) throw new ConfigValidationError(`${field} exceeds ${max} entries`);
		if (!v.every(ok)) throw new ConfigValidationError(`${field} has an invalid entry`);
		return v as string[];
	};
	return {
		policies: policies.map((p, i): WirePolicy => {
			if (!p || typeof p !== "object" || Array.isArray(p)) throw new ConfigValidationError(`containment.policies[${i}] must be an object`);
			const o = p as Record<string, unknown>;
			const field = `containment.policies[${i}]`;
			const target = containmentTargetOf(o.target);
			if (!target || target !== o.target) throw new ConfigValidationError(`${field}.target is not valid`);
			if (seen.has(target)) throw new ConfigValidationError(`${field}.target is a duplicate`);
			seen.add(target);
			if (o.mode !== "monitor" && o.mode !== "block") throw new ConfigValidationError(`${field}.mode must be monitor or block`);
			if (typeof o.learn_until !== "string" || (o.learn_until !== "" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(o.learn_until))) {
				throw new ConfigValidationError(`${field}.learn_until must be an RFC 3339 UTC time or empty`);
			}
			const w = (o.watch ?? {}) as Record<string, unknown>;
			return {
				target,
				mode: o.mode,
				learn_until: o.learn_until,
				allow_exec: list(o.allow_exec, `${field}.allow_exec`, isContainmentPath, MAX_CONTAINMENT_LIST),
				allow_write: list(o.allow_write, `${field}.allow_write`, isContainmentPath, MAX_CONTAINMENT_LIST),
				allow_hosts: list(o.allow_hosts, `${field}.allow_hosts`, isHostPattern, MAX_CONTAINMENT_LIST),
				learned_exec: list(o.learned_exec, `${field}.learned_exec`, isContainmentPath, MAX_CONTAINMENT_LIST),
				learned_write: list(o.learned_write, `${field}.learned_write`, isContainmentPath, MAX_CONTAINMENT_LIST),
				learned_hosts: list(o.learned_hosts, `${field}.learned_hosts`, isHostPattern, MAX_CONTAINMENT_LIST),
				protected_paths: list(o.protected_paths, `${field}.protected_paths`, (x) => isContainmentPath(x) && x !== "/", MAX_PROTECTED_PATHS),
				watch: { exec: bool(w.exec), write: bool(w.write), connect: bool(w.connect) },
			};
		}),
	};
}
