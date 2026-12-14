import net from "net";
import { promises as dns } from "dns";
import getMessage from "@/constants/messages";
import {
	isCloudMetadataAddress,
	isPrivateAddress,
	SsrfError,
	type LookupFn,
} from "@/lib/platform/connectors/datasource/http/safe-fetch";

// Where the exporter may connect.
//
// HTTP destinations go through safe-fetch, which refuses private, loopback
// and cloud-metadata targets and re-checks every redirect. Syslog is a raw TLS
// socket, so the same rules are applied here, and the socket is opened to the
// address that was checked rather than to the name (no second DNS answer).
//
// A self-hosted Shield360 often sends to a SIEM on the same private network,
// which is legitimate. That is an explicit per-deployment switch,
// SIEM_EXPORT_ALLOW_PRIVATE_NETWORK=true, and it is ignored by the hosted
// (cloud) edition, where a private address can only be somebody else's.
// Cloud metadata endpoints are refused whatever the switch says.

export const PRIVATE_NETWORK_ENV = "SIEM_EXPORT_ALLOW_PRIVATE_NETWORK";

const METADATA_HOSTNAMES = new Set([
	"metadata.google.internal",
	"metadata.goog",
	"metadata.azure.com",
	"instance-data",
	"instance-data.ec2.internal",
]);

/** Whether this deployment lets destinations live on a private network. */
export function siemAllowsPrivateNetwork(env: NodeJS.ProcessEnv = process.env): boolean {
	if (env.SHIELD360_EDITION === "cloud") return false;
	return String(env[PRIVATE_NETWORK_ENV] || "").toLowerCase() === "true";
}

/** safe-fetch options for an HTTP destination. HTTPS only unless private is allowed. */
export function siemFetchNetworkOptions(env: NodeJS.ProcessEnv = process.env) {
	const allowPrivateNetwork = siemAllowsPrivateNetwork(env);
	return { allowPrivateNetwork, allowHttp: allowPrivateNetwork };
}

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;

export function isValidHost(host: string): boolean {
	const bare = host.replace(/^\[|\]$/g, "");
	return net.isIP(bare) !== 0 || HOSTNAME.test(host);
}

const defaultLookup: LookupFn = async (hostname) => {
	const results = await dns.lookup(hostname, { all: true });
	return results.map((r) => ({ address: r.address }));
};

/**
 * The address a syslog connection may be opened to, or an SsrfError.
 * Every address the name resolves to is checked, not only the first.
 */
export async function resolveSyslogTarget(
	host: string,
	options: { allowPrivateNetwork?: boolean; lookup?: LookupFn } = {}
): Promise<{ address: string; servername?: string }> {
	const { addresses, servername } = await resolveSyslogAddresses(host, options);
	return servername === undefined ? { address: addresses[0] } : { address: addresses[0], servername };
}

/**
 * Every address a syslog connection may be opened to, in resolver order, all
 * of them checked. The sender tries them in turn, so a name with an IPv6
 * address the server does not listen on still reaches it over IPv4.
 */
export async function resolveSyslogAddresses(
	host: string,
	options: { allowPrivateNetwork?: boolean; lookup?: LookupFn } = {}
): Promise<{ addresses: string[]; servername?: string }> {
	const m = getMessage();
	const name = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
	if (!name || !isValidHost(name)) throw new SsrfError(m.SIEM_ERROR_INVALID_HOST);
	if (METADATA_HOSTNAMES.has(name)) throw new SsrfError(m.SIEM_ERROR_BLOCKED_ADDRESS(name));
	const allowPrivate = !!options.allowPrivateNetwork;
	if (!allowPrivate && (name === "localhost" || name.endsWith(".localhost"))) {
		throw new SsrfError(m.SIEM_ERROR_PRIVATE_ADDRESS(name));
	}

	const check = (address: string) => {
		if (isCloudMetadataAddress(address)) throw new SsrfError(m.SIEM_ERROR_BLOCKED_ADDRESS(name));
		if (!allowPrivate && isPrivateAddress(address)) throw new SsrfError(m.SIEM_ERROR_PRIVATE_ADDRESS(name));
	};

	if (net.isIP(name)) {
		check(name);
		return { addresses: [name] };
	}

	let addresses: { address: string }[];
	try {
		addresses = await (options.lookup || defaultLookup)(name);
	} catch {
		throw new SsrfError(m.SIEM_ERROR_UNRESOLVED(name));
	}
	if (!addresses.length) throw new SsrfError(m.SIEM_ERROR_UNRESOLVED(name));
	addresses.forEach(({ address }) => check(address));
	return { addresses: Array.from(new Set(addresses.map((a) => a.address))), servername: name };
}
