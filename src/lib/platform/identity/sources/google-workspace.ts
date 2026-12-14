import { parseServiceAccount, serviceAccountToken } from "@/lib/platform/agent-gateway/google-auth";
import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { DirectoryPerson, IdentitySourceError, SyncResult, emptyPerson } from "../types";

// Google Workspace: people from the Admin SDK Directory API, through a
// service account with domain-wide delegation acting as a Workspace admin.
// Scope: admin.directory.user.readonly.

const SCOPE = "https://www.googleapis.com/auth/admin.directory.user.readonly";
const MAX_PEOPLE = 100_000;

type WorkspaceUser = {
	id: string;
	primaryEmail?: string;
	suspended?: boolean;
	archived?: boolean;
	name?: { fullName?: string };
	organizations?: { primary?: boolean; department?: string; title?: string; costCenter?: string }[];
	relations?: { type?: string; value?: string }[];
	locations?: { buildingId?: string; area?: string }[];
	externalIds?: { type?: string; value?: string }[];
};

export type WorkspaceOptions = { apiBase?: string } & NetworkPolicy;

export async function syncGoogleWorkspace(
	serviceAccountJson: string,
	adminEmail: string,
	o: WorkspaceOptions
): Promise<SyncResult> {
	if (!adminEmail) throw new IdentitySourceError("Name the Workspace admin the service account acts as.");
	let token: string;
	try {
		token = (await serviceAccountToken(parseServiceAccount(serviceAccountJson), SCOPE, adminEmail, o)).token;
	} catch (error) {
		throw new IdentitySourceError(`${(error as Error).message} (the key needs domain-wide delegation for ${SCOPE})`);
	}
	const base = (o.apiBase || "https://admin.googleapis.com").replace(/\/+$/, "");
	const users: WorkspaceUser[] = [];
	let pageToken = "";
	do {
		const query = new URLSearchParams({ customer: "my_customer", maxResults: "500", projection: "full", ...(pageToken ? { pageToken } : {}) });
		const page = await gatewayJson<{ users?: WorkspaceUser[]; nextPageToken?: string }>(
			`${base}/admin/directory/v1/users?${query}`,
			{ headers: { Authorization: `Bearer ${token}` } },
			o
		).catch((error) => {
			throw new IdentitySourceError(`Reading Workspace users failed: ${(error as Error).message}`);
		});
		users.push(...(page.users || []));
		pageToken = page.nextPageToken || "";
	} while (pageToken && users.length < MAX_PEOPLE);

	const byEmail = new Map(users.map((u) => [String(u.primaryEmail || "").toLowerCase(), u]));
	const people: DirectoryPerson[] = users.map((u) => {
		const org = u.organizations?.find((x) => x.primary) || u.organizations?.[0];
		const managerEmail = u.relations?.find((r) => r.type === "manager")?.value || "";
		const manager = byEmail.get(managerEmail.toLowerCase());
		return {
			...emptyPerson(u.id),
			upn: u.primaryEmail || "",
			email: u.primaryEmail || "",
			displayName: u.name?.fullName || "",
			department: org?.department || "",
			jobTitle: org?.title || "",
			managerName: manager?.name?.fullName || managerEmail,
			managerUpn: managerEmail,
			office: u.locations?.[0]?.buildingId || u.locations?.[0]?.area || "",
			employeeId: u.externalIds?.find((x) => x.type === "organization")?.value || "",
			enabled: !u.suspended && !u.archived,
		};
	});
	return { people, devices: [] };
}
