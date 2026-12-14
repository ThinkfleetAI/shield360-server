import { gatewayFetch, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { DirectoryPerson, IdentitySourceError, SyncResult, emptyPerson } from "../types";

// Okta: people and their profile attributes (department, title, manager), for
// organisations whose directory is Okta rather than Entra ID. A read-only
// admin API token, sent as "SSWS <token>".

const MAX_PEOPLE = 100_000;

type OktaUser = {
	id: string;
	status?: string;
	profile?: {
		login?: string;
		email?: string;
		firstName?: string;
		lastName?: string;
		displayName?: string;
		department?: string;
		title?: string;
		manager?: string;
		managerId?: string;
		employeeNumber?: string;
		city?: string;
		organization?: string;
	};
};

/** Okta pages with an RFC 5988 Link header: rel="next". */
function nextLink(header: string | null): string | undefined {
	const match = (header || "").split(",").map((part) => part.match(/<([^>]+)>;\s*rel="next"/)).find(Boolean);
	return match ? match[1] : undefined;
}

export async function syncOkta(orgUrl: string, apiToken: string, o: NetworkPolicy): Promise<SyncResult> {
	if (!orgUrl || !apiToken) throw new IdentitySourceError("Set the Okta org URL and API token.");
	const base = orgUrl.replace(/\/+$/, "");
	const users: OktaUser[] = [];
	let next: string | undefined = `${base}/api/v1/users?limit=200`;
	while (next && users.length < MAX_PEOPLE) {
		// Every page must stay on the org: a next link elsewhere would carry the token away.
		if (new URL(next).origin !== new URL(base).origin) throw new IdentitySourceError("Okta sent a next page on another host.");
		const res = await gatewayFetch(next, { headers: { Authorization: `SSWS ${apiToken}`, Accept: "application/json" } }, o);
		if (res.status !== 200) {
			throw new IdentitySourceError(`Reading Okta users failed (check the org URL and token): HTTP ${res.status}: ${res.body.toString("utf8").slice(0, 200)}`);
		}
		users.push(...(JSON.parse(res.body.toString("utf8")) as OktaUser[]));
		next = nextLink(res.headers.get("link"));
	}
	// Manager is often a login or email rather than a name; map it to the name when it is someone we have.
	const byLogin = new Map(users.map((u) => [String(u.profile?.login || "").toLowerCase(), u]));
	const byId = new Map(users.map((u) => [u.id, u]));
	const nameOf = (u?: OktaUser) => (u ? u.profile?.displayName || [u.profile?.firstName, u.profile?.lastName].filter(Boolean).join(" ") : "");
	const people: DirectoryPerson[] = users.map((u) => {
		const p = u.profile || {};
		const manager = (p.managerId && byId.get(p.managerId)) || byLogin.get(String(p.manager || "").toLowerCase());
		return {
			...emptyPerson(u.id),
			upn: p.login || "",
			email: p.email || "",
			displayName: nameOf(u),
			department: p.department || "",
			jobTitle: p.title || "",
			managerName: manager ? nameOf(manager) : p.manager || "",
			managerUpn: manager?.profile?.login || "",
			office: p.city || "",
			employeeId: p.employeeNumber || "",
			enabled: !u.status || ["ACTIVE", "PASSWORD_EXPIRED", "RECOVERY", "LOCKED_OUT"].includes(u.status),
		};
	});
	return { people, devices: [] };
}
