// SHIELD: virtual patching, OS layer — "shielded by Edge". Pure and
// browser-safe.
//
// An OS package bug whose attack surface is a network protocol Edge
// terminates cannot be reached through Edge: the client's TLS handshake and
// its HTTP/2 or QUIC frames end at Edge, and Edge opens its own connections
// to the origin. That is coverage, not a patch: it changes no enforcement,
// holds only while the workload's own listeners are not reachable directly,
// and says nothing about the same library used elsewhere (openssl in an
// outbound TLS client is not shielded, and request content still reaches an
// HTTP server). The list is deliberately small and explicit; a package not
// on it is never called shielded.
//
// Package names are the ones the OS inventory reports: the Debian/Ubuntu
// source package, the Alpine origin.

export type ShieldSurface = "tls" | "http";

/** The OS packages whose network attack surface Edge terminates, and which surface. */
export const EDGE_SHIELD_PACKAGES: Readonly<Record<string, ShieldSurface>> = {
	// TLS libraries: the server side of the handshake and record layer.
	openssl: "tls",
	gnutls28: "tls", // Debian/Ubuntu source package
	gnutls: "tls", // Alpine origin
	mbedtls: "tls",
	wolfssl: "tls",
	// HTTP servers and the HTTP/2 library: connection-level framing (HTTP/2, QUIC).
	nginx: "http",
	apache2: "http",
	lighttpd: "http",
	nghttp2: "http",
};

/**
 * shielded             behind Edge, and every listener the service map saw is loopback or a private address
 * behind_edge_unknown  behind Edge, but whether the listeners are reachable directly cannot be told
 *                      (no service map data, a wildcard or public listener, or a host target)
 * not_behind_edge      the app has no Edge route
 * not_applicable       the package's bugs are not in a protocol Edge terminates
 * unknown              the Edge settings could not be read
 */
export const EDGE_SHIELD_STATES = ["shielded", "behind_edge_unknown", "not_behind_edge", "not_applicable", "unknown"] as const;
export type EdgeShieldState = (typeof EDGE_SHIELD_STATES)[number];
export type EdgeShield = { state: EdgeShieldState; surface: ShieldSurface | null };

export type Listener = { ip: string; port: number };

/** Loopback or a private (RFC 1918, RFC 4193, link-local) address; a wildcard or public one is not. */
export function isInternalAddress(ip: string): boolean {
	const v = ip.trim().toLowerCase();
	if (v.startsWith("::ffff:")) return isInternalAddress(v.slice(7));
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v);
	if (m) {
		const [a, b] = [Number(m[1]), Number(m[2])];
		if (a === 0) return false; // 0.0.0.0: every interface
		return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
	}
	if (v === "::1") return true;
	if (v === "::" || !v.includes(":")) return false;
	return /^f[cd][0-9a-f]{2}:/.test(v) || /^fe[89ab][0-9a-f]:/.test(v);
}

export function edgeShieldOf(input: {
	package: string;
	/** The app's Edge routes; null: the Edge settings could not be read. */
	routes: string[] | null;
	/** The host itself (its listeners cannot be attributed to one app). */
	host: boolean;
	/** The workload's listeners from the service map; null: not known. */
	listeners: Listener[] | null;
}): EdgeShield {
	const surface = EDGE_SHIELD_PACKAGES[input.package.toLowerCase()] ?? null;
	if (!surface) return { state: "not_applicable", surface: null };
	if (input.routes === null) return { state: "unknown", surface };
	if (!input.routes.length) return { state: "not_behind_edge", surface };
	if (input.host || !input.listeners || !input.listeners.length) return { state: "behind_edge_unknown", surface };
	return { state: input.listeners.every((l) => isInternalAddress(l.ip)) ? "shielded" : "behind_edge_unknown", surface };
}
