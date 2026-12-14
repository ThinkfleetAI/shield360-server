import { accountKey, hostKey } from "@/lib/platform/identity/match";
import type { UsagePeopleBySource } from "@/lib/usage/shared";

// SHIELD: usage metering — who counts as one monitored person. Pure: the
// usage job reads the observations and directory links and hands them here.
//
// A monitored person is someone whose AI use a Shield360 source reported in
// the month. The sources report people differently:
//
//   machine   the collector: the OS account ("rrader", "CONTOSO\rrader")
//             and the machine name
//   browser   the browser extension: the browser profile's email, or no one
//             (a profile not signed in) on host "browser:<install id>"
//   gateway   the AI proxy (local or hosted): the user the caller named
//             (a header, often an email) or the proxy's configured user
//
// One person on a laptop with the collector and a browser with the extension
// is one person, not two. Each observation becomes one person key, in this
// order, and the month's count is the number of distinct keys across every
// environment of the organisation:
//
//   1. An email (normalised: trimmed, lower case, no "mailto:", no "+tag"
//      in the local part) is the person: "email:ryan.rader@contoso.com".
//   2. An account name the directory knows (identity connectors map
//      collector users to directory people: shield360_directory_user_map,
//      built by lib/platform/identity/match.ts matchUsers) becomes that
//      person's email, so it meets the same person's browser.
//   3. Any other account name is "account:<name>" (the domain dropped, lower
//      case): the same account on two machines is one person, as the seat
//      count has always said. If exactly one email person in the month has
//      that name as the local part of their email (dots, dashes and
//      underscores ignored: "ryanrader" ~ "ryan.rader@…"), the account is
//      that person.
//   4. A machine with no user name is "host:<machine>", unless someone named
//      was seen on that machine in the same environment: then it is theirs.
//   5. A browser with no profile signed in is its own unattributed person:
//      nothing ties it to anyone, and it is still someone's AI use.
//   6. A gateway call with no user is no one: a proxy is shared plumbing,
//      not a person, and its users are counted where they are named.
//
// Where the rules could merge two people or split one, they merge: a person
// known by email is never counted twice, and the count can only be low.

export type IdentitySource = "machine" | "browser" | "gateway";

export type ActivityObservation = {
	/** The environment (database config) it was reported in. */
	tenantId: string;
	source: IdentitySource;
	/** The enrolled device or hosted proxy key it came from. */
	deviceId: string;
	userName: string;
	hostName: string;
};

/** The directory's email for a collector account in one environment. */
export type DirectoryLink = { tenantId: string; userName: string; email: string };

export type PeopleCount = {
	total: number;
	bySource: UsagePeopleBySource;
	/** People known by no email or account. */
	unattributed: number;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A person's email in one form, or null when the value is not an email. */
export function normaliseEmail(value: unknown): string | null {
	if (typeof value !== "string") return null;
	let text = value.trim().toLowerCase();
	if (text.startsWith("mailto:")) text = text.slice("mailto:".length);
	if (!EMAIL.test(text) || text.length > 320) return null;
	const at = text.lastIndexOf("@");
	const local = text.slice(0, at).split("+")[0];
	return local ? `${local}@${text.slice(at + 1)}` : null;
}

const compact = (value: string) => value.replace(/[._-]/g, "");

type Keyed = { key: string; source: IdentitySource; tenantId: string; host: string };

/** The person key of one observation before account and host merging (rules 1–6), or null for no one. */
function firstKey(o: ActivityObservation, links: Map<string, string>): string | null {
	const user = String(o.userName || "").trim();
	const email = normaliseEmail(user);
	if (email) return `email:${email}`;
	if (user) {
		const account = accountKey(user);
		if (account) {
			const linked = links.get(`${o.tenantId}\u0000${account}`);
			return linked ? `email:${linked}` : `account:${account}`;
		}
	}
	if (o.source === "gateway") return null;
	if (o.source === "browser") return `browser:${o.deviceId || hostKey(o.hostName)}`;
	const host = hostKey(o.hostName);
	return host ? `host:${host}` : null;
}

/** Counts the distinct people among a month's observations. */
export function countPeople(observations: ActivityObservation[], links: DirectoryLink[]): PeopleCount {
	const directory = new Map<string, string>();
	for (const link of links) {
		const email = normaliseEmail(link.email);
		const account = accountKey(link.userName);
		if (email && account) directory.set(`${link.tenantId}\u0000${account}`, email);
	}

	const keyed: Keyed[] = [];
	for (const o of observations) {
		const key = firstKey(o, directory);
		if (key) keyed.push({ key, source: o.source, tenantId: o.tenantId, host: hostKey(o.hostName) });
	}

	// Rule 3: an account whose name is exactly one email person's local part.
	const byLocal = new Map<string, Set<string>>();
	for (const { key } of keyed) {
		if (!key.startsWith("email:")) continue;
		const local = compact(key.slice("email:".length).split("@")[0]);
		if (!local) continue;
		const set = byLocal.get(local) ?? new Set<string>();
		set.add(key);
		byLocal.set(local, set);
	}
	const alias = (key: string) => {
		if (!key.startsWith("account:")) return key;
		const matches = byLocal.get(compact(key.slice("account:".length)));
		return matches && matches.size === 1 ? Array.from(matches)[0] : key;
	};

	// Rule 4: a nameless machine belongs to whoever was named on it.
	const namedHosts = new Set<string>();
	for (const k of keyed) if (k.host && (k.key.startsWith("email:") || k.key.startsWith("account:"))) namedHosts.add(`${k.tenantId}\u0000${k.host}`);

	const people = new Set<string>();
	const bySource: Record<IdentitySource, Set<string>> = { machine: new Set(), browser: new Set(), gateway: new Set() };
	const unattributed = new Set<string>();
	for (const k of keyed) {
		if (k.key.startsWith("host:") && namedHosts.has(`${k.tenantId}\u0000${k.host}`)) continue;
		const key = alias(k.key);
		people.add(key);
		bySource[k.source].add(key);
		if (key.startsWith("host:") || key.startsWith("browser:")) unattributed.add(key);
	}
	return {
		total: people.size,
		bySource: { machine: bySource.machine.size, browser: bySource.browser.size, gateway: bySource.gateway.size },
		unattributed: unattributed.size,
	};
}
