// Who a collector user is in the directory.
//
// The collector reports the OS account ("rrader") and the machine name
// ("Ryans-MacBook-Pro.local"); directories speak in sign-in names
// ("ryan.rader@contoso.com") and bare host names. A match is only made when it
// is unambiguous — a wrong department on someone's page is worse than none —
// and the method is kept, so a page can say how it knows.

export type MatchMethod = "account" | "name" | "device";

export type MatchablePerson = {
	connectorId: string;
	externalId: string;
	upn: string;
	email: string;
	accountName: string;
};

export type MatchableDevice = { hostKey: string; primaryUser: string; lastUser: string };

/** A host name as every source can agree on it: lower case, no domain. */
export function hostKey(name: string): string {
	return String(name || "")
		.trim()
		.toLowerCase()
		.split(".")[0];
}

/** An account as written by Windows or a directory, reduced to its name: "CONTOSO\\rrader" → "rrader". */
export function accountKey(name: string): string {
	const value = String(name || "").trim().toLowerCase();
	const slash = value.lastIndexOf("\\");
	return slash >= 0 ? value.slice(slash + 1) : value;
}

const localPart = (address: string) => accountKey(address).split("@")[0];
/** "ryan.rader" and "ryan_rader" and "ryanrader" are the same name here. */
const compact = (value: string) => value.replace(/[._-]/g, "");

function unique<T>(items: T[], key: (item: T) => string): T | null {
	const seen = new Map<string, T>();
	for (const item of items) seen.set(key(item), item);
	return seen.size === 1 ? Array.from(seen.values())[0] : null;
}

/** The same person seen by two sources is one person: keyed by sign-in, then email. */
const personKey = (p: MatchablePerson) => (p.upn || p.email || `${p.connectorId}:${p.externalId}`).toLowerCase();

/**
 * Matches each collector user to one directory person, or leaves them out.
 * `hostsByUser` is the machines each user was seen on.
 */
export function matchUsers<P extends MatchablePerson>(
	userNames: string[],
	hostsByUser: Map<string, string[]>,
	people: P[],
	devices: MatchableDevice[]
): Map<string, { person: P; method: MatchMethod }> {
	const out = new Map<string, { person: P; method: MatchMethod }>();
	const byIdentity = (id: string) => {
		const key = accountKey(id);
		if (!key) return null;
		return unique(
			people.filter(
				(p) =>
					p.upn.toLowerCase() === key ||
					p.email.toLowerCase() === key ||
					accountKey(p.accountName) === key ||
					(!key.includes("@") && (localPart(p.upn) === key || localPart(p.email) === key))
			),
			personKey
		);
	};

	const usersByHost = new Map<string, Set<string>>();
	for (const [user, hosts] of Array.from(hostsByUser.entries())) {
		for (const host of hosts) {
			const set = usersByHost.get(hostKey(host)) ?? new Set<string>();
			set.add(accountKey(user));
			usersByHost.set(hostKey(host), set);
		}
	}

	for (const userName of userNames) {
		const user = accountKey(userName);
		if (!user) continue;

		// 1. The account name is the directory's own name for them.
		const exact = unique(
			people.filter((p) => accountKey(p.accountName) === user || localPart(p.upn) === user || localPart(p.email) === user),
			personKey
		);
		if (exact) {
			out.set(userName, { person: exact, method: "account" });
			continue;
		}

		// 2. The owner or last sign-in of their machine, per device management
		// or EDR — only for a machine the collector saw no other account on: a
		// shared or lab machine's owner is not everyone who signs in to it.
		const hosts = new Set((hostsByUser.get(userName) || []).map(hostKey));
		const soleUserHosts = new Set(Array.from(hosts).filter((h) => (usersByHost.get(h)?.size ?? 0) === 1));
		const candidates = devices
			.filter((d) => soleUserHosts.has(d.hostKey))
			.flatMap((d) => [d.primaryUser, d.lastUser])
			.map((id) => byIdentity(id))
			.filter((p): p is P => !!p);
		const viaDevice = unique(candidates, personKey);
		if (viaDevice) {
			out.set(userName, { person: viaDevice, method: "device" });
			continue;
		}

		// 3. The same name, punctuated differently: "ryanrader" ↔ "ryan.rader@…".
		const loose = unique(
			people.filter((p) => [localPart(p.upn), localPart(p.email), accountKey(p.accountName)].some((n) => n && compact(n) === compact(user))),
			personKey
		);
		if (loose) out.set(userName, { person: loose, method: "name" });
	}
	return out;
}
