// SHIELD: the caller's address, for per-address limits inside the app.
//
// Behind the hosted service's load balancer (AWS ALB, X-Forwarded-For in its
// default "append" mode) the request reaches a pod with
//
//   X-Forwarded-For: <whatever the client sent>, <the address the ALB saw>
//
// so only the entries the trusted proxies appended can be believed; anything to
// their left was written by the client. The leftmost entry, and X-Real-IP
// (which the ALB does not set), are therefore not used: a client could put any
// value there and get a fresh allowance for every request.
//
// SHIELD360_TRUSTED_PROXY_HOPS is how many proxies append to the header in
// front of the app (default 1, the ALB). 0 means no proxy is trusted: no
// header is believed and every caller shares one bucket.
//
// Returns null when there is no address to believe; callers then fall back to
// a shared bucket rather than skipping the limit.

type Env = Record<string, string | undefined>;
type HeaderSource = Headers | Record<string, unknown> | null | undefined;

const MAX_HOPS = 5;
/** IPv4, IPv6 (optionally with a zone or embedded v4) — characters and length only. */
const ADDRESS = /^[0-9A-Fa-f:.%]{2,45}$/;

function trustedHops(env: Env): number {
	const configured = env.SHIELD360_TRUSTED_PROXY_HOPS;
	if (configured === undefined || configured.trim() === "") return 1;
	const hops = Number(configured);
	return Number.isInteger(hops) && hops >= 0 && hops <= MAX_HOPS ? hops : 1;
}

function headerValue(headers: HeaderSource, name: string): string | undefined {
	if (!headers) return undefined;
	if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name) ?? undefined;
	const value = (headers as Record<string, unknown>)[name];
	if (typeof value === "string") return value;
	// Node joins repeated headers into one string, but a raw header map can hold an array.
	if (Array.isArray(value)) return value.filter((v) => typeof v === "string").join(",");
	return undefined;
}

export function clientAddress(headers: HeaderSource, env: Env = process.env): string | null {
	const hops = trustedHops(env);
	if (hops === 0) return null;
	const forwarded = headerValue(headers, "x-forwarded-for");
	if (!forwarded) return null;
	const entries = forwarded
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
	if (!entries.length) return null;
	// The address the outermost trusted proxy saw; with fewer entries than
	// hops, the leftmost is the one the first proxy wrote.
	const candidate = entries[Math.max(0, entries.length - hops)];
	return ADDRESS.test(candidate) ? candidate.toLowerCase() : null;
}
