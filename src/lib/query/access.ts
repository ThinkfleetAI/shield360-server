import { createHash, randomBytes } from "crypto";
import getMessage from "@/constants/messages";
import { QueryError } from "@/lib/query/errors";
import { accessOf, nameOf, type ResolvedSource } from "@/lib/query/sources";
import type { Reveal } from "@/lib/query/sql";
import type { ModuleId } from "@/lib/modules/catalog";
import type { WorkspaceId } from "@/lib/workspaces/catalog";

// SHIELD: query engine — who may read which source.
//
// The engine reads every kind of data, so the page a query comes from decides
// nothing. Each source a request names is checked on the server against the
// person asking: their role must grant the source's permission, their role
// view and workspaces must reach its module, and the organisation must hold
// that module where modules are sold (lib/modules/enforcement.ts
// refuseModuleForCaller). One source refused refuses the request — nothing is
// silently left out of a formula.
//
// The data source read is always the caller's own current one (resolved from
// the session or API key), never one named in the request.

export type QueryPrincipal = {
	userId?: string | null;
	organisationId?: string | null;
	roleKey?: string | null;
	projectRoleKey?: string | null;
	permissions: Iterable<string>;
	organisationPermissions?: Iterable<string>;
};

/** What the caller may see unmasked: people, and client addresses. */
export async function revealOf(principal: QueryPrincipal): Promise<Reveal> {
	const { allows } = await import("@/lib/rbac/permissions");
	const grants = Array.from(principal.permissions ?? []);
	return {
		person: allows(grants, "collector.read"),
		// The same rule as the pages that show full client addresses (edge/block-address.ts).
		address: allows(grants, "collector.enroll") && allows(grants, "collector.policy"),
	};
}

async function grants(principal: QueryPrincipal, permission: string): Promise<boolean> {
	const { allowsOrganisationWide } = await import("@/lib/rbac/permissions");
	const { PERMISSION_ALIASES, normalisePermission, isDeclared } = await import("@/lib/rbac/catalog");
	if (!isDeclared(permission)) return false;
	const wanted = PERMISSION_ALIASES[normalisePermission(permission)] || [permission];
	return wanted.every((key) => allowsOrganisationWide({ permissions: principal.permissions } as never, key));
}

export type SourceAccess = { name: string; workspace: WorkspaceId; module: ModuleId; permission: string };

/** Throws a QueryError (402/403) naming the first source the caller may not read. */
export async function authorizeAccess(principal: QueryPrincipal, sources: readonly SourceAccess[]): Promise<void> {
	const m = getMessage();
	const { refuseModuleForCaller } = await import("@/lib/modules/enforcement");
	const checked = new Map<string, QueryError | null>();
	for (const source of sources) {
		const key = `${source.permission}\u0000${source.module}`;
		if (!checked.has(key)) {
			let refusal: QueryError | null = null;
			if (!(await grants(principal, source.permission))) refusal = new QueryError(403, "source_refused", "");
			else {
				const refused = await refuseModuleForCaller(source.module, principal as never);
				if (refused) refusal = new QueryError(refused.status === 402 ? 402 : 403, "source_refused", "");
			}
			checked.set(key, refusal);
		}
		const refusal = checked.get(key);
		if (refusal) {
			const words = refusal.status === 402 ? m.QUERY_SOURCE_NOT_HELD(source.name, m.MODULE_NAME(source.module)) : m.QUERY_SOURCE_REFUSED(source.name);
			throw new QueryError(refusal.status, "source_refused", words);
		}
	}
}

export const accessOfSource = (s: ResolvedSource): SourceAccess => ({ name: nameOf(s), ...accessOf(s) });

/** Whether the caller may read a source (for the catalog: sources offered are the ones held). */
export async function mayRead(principal: QueryPrincipal, access: SourceAccess): Promise<boolean> {
	try {
		await authorizeAccess(principal, [access]);
		return true;
	} catch {
		return false;
	}
}

let processSecret: string | null = null;

/**
 * The key people's and addresses' pseudonyms are made with: per organisation,
 * from the server's own secret (a random one per process when there is none,
 * so pseudonyms then change on restart rather than becoming guessable).
 */
export function pseudonymKey(organisationId: string): string {
	const secret = process.env.NEXTAUTH_SECRET || (processSecret ??= randomBytes(32).toString("hex"));
	return createHash("sha256").update(`shield360-query-pseudonym\u0000${secret}\u0000${organisationId}`).digest("hex");
}
