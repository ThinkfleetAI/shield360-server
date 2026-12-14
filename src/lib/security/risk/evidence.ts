import { redactSecrets } from "@/lib/platform/analyst/privacy";
import { clientNetworkOf } from "./score";

// SHIELD: risk drill-down — a raw record made safe to show. Keys that name a
// credential lose their value; strings lose credential-shaped substrings; a
// client address becomes its network unless the viewer may see addresses
// (the same rule as the live map). Bounded in depth, keys, array length and
// string length, so one huge record cannot fill the page. Pure.

const SECRET_KEY = /pass(word)?|secret|token|cookie|authori[sz]ation|api[_-]?key|licen[cs]e[_-]?key|credential|session[_-]?id|private[_-]?key/i;
const IPV4 = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g;
const LIMITS = { depth: 5, keys: 60, array: 30, string: 1000 } as const;

export const REDACTED = "[redacted]";

/** A full IPv4 address in text becomes its /24 network. IPv6 is masked by key (see maskRecord). */
export const maskAddresses = (text: string) => text.replace(IPV4, (whole) => clientNetworkOf(whole) ?? whole);

const ADDRESS_KEY = /^(client_?ip|client|address|source_?ip|remote_?addr|ip|target|x-forwarded-for)$/i;

export function maskRecord(value: unknown, opts: { addresses: boolean }, depth = 0, key = ""): unknown {
	if (key && SECRET_KEY.test(key)) return REDACTED;
	if (value === null || value === undefined) return null;
	if (typeof value === "string") {
		let out = redactSecrets(value.length > LIMITS.string ? `${value.slice(0, LIMITS.string - 1)}…` : value);
		if (!opts.addresses) {
			out = maskAddresses(out);
			if (ADDRESS_KEY.test(key) && out.includes(":")) out = clientNetworkOf(out) ?? REDACTED;
		}
		return out;
	}
	if (typeof value === "number" || typeof value === "boolean") return value;
	if (value instanceof Date) return value.toISOString();
	if (depth >= LIMITS.depth) return "…";
	if (Array.isArray(value)) return value.slice(0, LIMITS.array).map((v) => maskRecord(v, opts, depth + 1, key));
	if (typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, LIMITS.keys)) out[k] = maskRecord(v, opts, depth + 1, k);
		return out;
	}
	return null;
}
