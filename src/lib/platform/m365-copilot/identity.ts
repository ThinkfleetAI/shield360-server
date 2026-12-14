import { accountHash, domainOf, normaliseEmail, storedIdentifier, type EmailStorageSettings } from "@/lib/platform/ai-accounts/email";

// SHIELD: Microsoft 365 Copilot — what of a person's identity is kept.
//
// The connector's directory mapping is the tenant's own Copilot licence
// holders (members, not guests). Those are company identities, kept in full
// as the directory keeps them, and tied to the collector user name the
// directory maps them to. Anyone else an audit record or report names — a
// guest, an unlicensed Copilot Chat user on another domain — is handled as AI
// account identity handles a personal account (ai-accounts/email.ts): a
// masked form and a keyed hash under the organisation's key, in full only
// when the organisation opted in to keeping personal emails. Concealed report
// ids are Microsoft's own hashes, kept only as our keyed hash of them.

export type IdentityContext = {
	/** Lower-cased UPNs and mails of the tenant's member licence holders. */
	members: Set<string>;
	/** Company email domains (AI account settings, else the organisation's members' domains). */
	companyDomains: Set<string>;
	settings: EmailStorageSettings;
	hashKey: string;
	/** Directory UPN or email → collector user name (mirror-seats directoryOf). */
	directory: Map<string, string>;
};

export type StoredPerson = {
	/** The identifier as stored: full, masked, or "". */
	user: string;
	userHash: string;
	/** The collector user name, for company identities the directory maps; "". */
	userName: string;
	/** Whether the full identifier is kept. */
	full: boolean;
};

const CONCEALED = /^[0-9a-f]{32}$/i;

export function isCompanyIdentity(upn: string, ctx: Pick<IdentityContext, "members" | "companyDomains">): boolean {
	const id = upn.trim().toLowerCase();
	if (!id || id.includes("#ext#")) return false;
	if (ctx.members.has(id)) return true;
	const domain = domainOf(normaliseEmail(id));
	return !!domain && ctx.companyDomains.has(domain);
}

export function storePerson(upn: string, ctx: IdentityContext): StoredPerson {
	const id = (upn || "").trim().toLowerCase();
	if (!id) return { user: "", userHash: "", userName: "", full: false };
	if (CONCEALED.test(id)) return { user: "", userHash: accountHash(ctx.hashKey, "login", `m365-concealed:${id}`), userName: "", full: false };
	const company = isCompanyIdentity(id, ctx);
	const kept = storedIdentifier({ email: id, login: "" }, company, ctx.settings, ctx.hashKey);
	const user = kept.stored === "full" ? kept.full : kept.stored === "masked" ? kept.masked : "";
	// Only a company identity is tied to a person's page: a personal address is never guessed into one.
	const userName = company && kept.stored === "full" ? ctx.directory.get(id) || id.split("@")[0] : "";
	return { user, userHash: kept.hash, userName, full: kept.stored === "full" };
}
