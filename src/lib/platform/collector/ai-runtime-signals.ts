import { withoutHome } from "@/lib/platform/collector/ai-software";

// SHIELD: AI runtime signals — what ingest keeps of a network observation's
// AI hostnames and of an `ai_runtime` record, whatever the machine sent.
//
// A current collector reports only hostnames its AI catalog matched, and for
// on-device AI only signature ids, model formats and an executable path with
// the home directory as ~ (cli/internal/collector/netobserve hostnames.go,
// airuntime). This is for collectors that do not: a hostname list is cut to
// well-formed names, at most eight; runtimes and formats to short ids; a path
// in a home directory to ~/….

export const NETOBSERVE_HOSTS_ATTR = "shield360.netobserve.hosts";
export const NETOBSERVE_EVIDENCE_ATTR = "shield360.netobserve.evidence";

export const AI_RUNTIME_ATTRS = {
	ids: "shield360.ai_runtime.ids",
	modelFormats: "shield360.ai_runtime.model_formats",
	system: "shield360.ai_runtime.system",
	instances: "shield360.ai_runtime.instances",
	path: "process.executable.path",
} as const;

/** Hostnames kept per observation, as the collector bounds them. */
export const MAX_AI_HOSTS = 8;

/** The runtimes the collector's signature list names (airuntime/signatures.go). */
export const AI_RUNTIME_IDS = ["onnxruntime", "llama.cpp", "whisper.cpp", "ctranslate2", "coreml", "tflite", "tensorflow", "pytorch", "safetensors", "mlx", "openvino", "directml", "winml", "cuda"] as const;

const LABEL = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME = new RegExp(`^${LABEL}(\\.${LABEL})+$`);
const RUNTIME_ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const MODEL_FORMAT = /^[a-z0-9]{1,16}$/;

type Attrs = Record<string, unknown>;

/** A comma-separated list as it may be kept: well-formed entries, deduplicated, bounded. */
function cleanList(raw: unknown, valid: (s: string) => boolean, max: number): string {
	if (typeof raw !== "string") return "";
	const out: string[] = [];
	for (const part of raw.split(",")) {
		const v = part.trim().toLowerCase().replace(/\.$/, "");
		if (!v || v.length > 253 || !valid(v) || out.includes(v)) continue;
		out.push(v);
		if (out.length >= max) break;
	}
	return out.join(",");
}

export const cleanAiHosts = (raw: unknown) => cleanList(raw, (h) => HOSTNAME.test(h), MAX_AI_HOSTS);

/** A network observation's hostname attributes as they may be kept. */
export function sanitiseNetworkHosts(attrs: Attrs): { attrs: Attrs; changed: boolean } {
	const hosts = attrs[NETOBSERVE_HOSTS_ATTR];
	const evidence = attrs[NETOBSERVE_EVIDENCE_ATTR];
	if (hosts === undefined && evidence === undefined) return { attrs, changed: false };
	const out: Attrs = { ...attrs };
	const cleanHosts = cleanAiHosts(hosts);
	if (cleanHosts) out[NETOBSERVE_HOSTS_ATTR] = cleanHosts;
	else delete out[NETOBSERVE_HOSTS_ATTR];
	if (evidence !== "hostname" && evidence !== "address") delete out[NETOBSERVE_EVIDENCE_ATTR];
	const changed = out[NETOBSERVE_HOSTS_ATTR] !== hosts || out[NETOBSERVE_EVIDENCE_ATTR] !== evidence;
	return { attrs: changed ? out : attrs, changed };
}

/** An `ai_runtime` record as it may be kept, or null when it names no runtime. */
export function sanitiseAiRuntime(attrs: Attrs): { attrs: Attrs; changed: boolean } | null {
	const a = AI_RUNTIME_ATTRS;
	const ids = cleanList(attrs[a.ids], (s) => RUNTIME_ID.test(s), 16);
	if (!ids) return null;
	const out: Attrs = { ...attrs, [a.ids]: ids };
	const formats = cleanList(attrs[a.modelFormats], (s) => MODEL_FORMAT.test(s), 8);
	if (formats) out[a.modelFormats] = formats;
	else delete out[a.modelFormats];
	if (out[a.path] !== undefined) out[a.path] = withoutHome(out[a.path]);
	const changed = Object.keys(attrs).some((key) => attrs[key] !== out[key]) || Object.keys(out).length !== Object.keys(attrs).length;
	return { attrs: changed ? out : attrs, changed };
}

/** A stored comma list read back as an array. */
export const splitList = (raw: unknown): string[] =>
	typeof raw === "string" && raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];
