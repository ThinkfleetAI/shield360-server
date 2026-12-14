import { MODULE_IDS, withImpliedModules, type ModuleId, type ModuleOrCore } from "@/lib/modules/catalog";
import {
	discoveryModuleForApi,
	discoveryModuleForPage,
	eitherModulesForApi,
	eitherModulesForPage,
	isModuleExemptApi,
	isModuleExemptPage,
	isRuntimeApiPath,
	moduleForApiPath,
	moduleForPagePath,
	sharedModulesForApi,
	sharedModulesForPage,
} from "@/lib/modules/routes";
import type { RoleView } from "@/lib/modules/role-views";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";
// SHIELD: workspaces — the workspaces this person was given.
import { WORKSPACE_IDS, type WorkspaceId } from "@/lib/workspaces/catalog";
import { workspacesReach } from "@/lib/workspaces/access";

// SHIELD: product modules — the client's view of the current organisation's
// modules, from the layout's snapshot. Where modules are not sold the
// snapshot is absent and nothing is ever locked. Pure; presentation only.

export type ModuleAccess = {
	enforced: boolean;
	channel: ModuleAccessSnapshot["channel"];
	auditor: boolean;
	/** SHIELD: role views — the narrowed view this person's role gives them, if any. */
	roleView: RoleView | null;
	/** SHIELD: workspaces — the workspaces this person's role and groups give them (all four unless narrowed). */
	workspaces: WorkspaceId[];
	granted: ModuleId[];
	grants: ModuleAccessSnapshot["grants"];
	/** Modules not held whose read-only discovery view is open. */
	discover: ModuleId[];
	seatWarnings: NonNullable<ModuleAccessSnapshot["seatWarnings"]>;
	/** SHIELD: usage metering — meters at 90% or more of what was bought. */
	usageWarnings: NonNullable<ModuleAccessSnapshot["usageWarnings"]>;
	/** Whether the module (or core) is available to the current person. */
	holds: (module: ModuleOrCore | null) => boolean;
	/** The module a page belongs to, when the current person does not hold it; else null. */
	lockedModuleFor: (link?: string | null) => ModuleId | null;
	/**
	 * SHIELD: workspaces — the module a page belongs to when none of the
	 * workspaces the person's role and groups give them opens it, whatever the
	 * plan holds; else null. The page gate refuses it before any upsell, the
	 * same answer the server gives its reads (enforcement.ts).
	 */
	workspaceRefusedFor: (link?: string | null) => ModuleId | null;
	/**
	 * The module a page is shown read-only for: a discovery page of a module
	 * not held (or an exempt page such as legal holds), for the upsell banner.
	 */
	readOnlyModuleFor: (link?: string | null) => ModuleId | null;
	/**
	 * The module an API request needs and the current person does not hold;
	 * else null. A panel that would read another module's data shows its
	 * teaser instead of fetching (components/module-teaser.tsx).
	 */
	lockedModuleForApi: (path: string, method?: string) => ModuleId | null;
	/**
	 * SHIELD: app limits (SaaS) — the module whose full view a page is not
	 * showing: its owner, when the page is open only through another module
	 * (routes.ts SHARED_PAGE_ROUTES), and the page shows its narrower view.
	 */
	narrowedModuleFor: (link?: string | null) => ModuleId | null;
};

export function moduleAccessOf(snapshot: ModuleAccessSnapshot | undefined | null): ModuleAccess {
	const enforced = Boolean(snapshot?.enforced);
	// SHIELD: product modules — Developer brings Observability (catalog.ts
	// MODULE_IMPLIES); the server's snapshot already says so, and a snapshot
	// from before the split reads the same.
	const granted = enforced && snapshot ? withImpliedModules(snapshot.granted) : [...MODULE_IDS];
	const discover = enforced && snapshot ? snapshot.discover || [] : [];
	const holds = (module: ModuleOrCore | null) => !enforced || module === null || module === "core" || granted.includes(module);
	const notHeld = (owner: ModuleOrCore | null): ModuleId | null => (owner && owner !== "core" && !holds(owner) ? owner : null);
	// SHIELD: app limits (SaaS) — shared routes open on the hosted SaaS only.
	const sharedOpen = (modules: readonly ModuleId[]) => snapshot?.channel === "hosted" && modules.some((module) => holds(module));
	return {
		enforced,
		channel: snapshot?.channel ?? null,
		auditor: Boolean(snapshot?.auditor),
		roleView: snapshot?.roleView ?? (snapshot?.auditor ? "auditor" : null),
		workspaces: snapshot?.workspaces ? WORKSPACE_IDS.filter((id) => snapshot.workspaces!.includes(id)) : [...WORKSPACE_IDS],
		granted,
		grants: snapshot?.grants || [],
		discover,
		seatWarnings: enforced ? snapshot?.seatWarnings || [] : [],
		usageWarnings: enforced ? snapshot?.usageWarnings || [] : [],
		holds,
		lockedModuleFor: (link) => {
			if (!enforced || !link || !link.startsWith("/")) return null;
			const owner = notHeld(moduleForPagePath(link));
			if (!owner) return null;
			if (isModuleExemptPage(link)) return null;
			if (discoveryModuleForPage(link) === owner && discover.includes(owner)) return null;
			if (sharedOpen(sharedModulesForPage(link))) return null;
			// SHIELD: logs — a second module opens the page in full, on every channel.
			if (eitherModulesForPage(link).some(holds)) return null;
			return owner;
		},
		workspaceRefusedFor: (link) => {
			const given = snapshot?.workspaces;
			if (!given || !link || !link.startsWith("/")) return null;
			const owner = moduleForPagePath(link);
			if (!owner || owner === "core") return null;
			return workspacesReach(given, [owner, ...sharedModulesForPage(link), ...eitherModulesForPage(link)]) ? null : owner;
		},
		readOnlyModuleFor: (link) => {
			if (!enforced || !link || !link.startsWith("/")) return null;
			const owner = notHeld(moduleForPagePath(link));
			if (!owner) return null;
			if (isModuleExemptPage(link)) return owner;
			return discoveryModuleForPage(link) === owner && discover.includes(owner) ? owner : null;
		},
		lockedModuleForApi: (path, method = "POST") => {
			if (!enforced || !path.startsWith("/api/") || isRuntimeApiPath(path) || isModuleExemptApi(path, method)) return null;
			const owner = notHeld(moduleForApiPath(path));
			if (!owner) return null;
			if (sharedOpen(sharedModulesForApi(path, method))) return null;
			if (eitherModulesForApi(path, method).some(holds)) return null;
			return discoveryModuleForApi(path, method) === owner && discover.includes(owner) ? null : owner;
		},
		narrowedModuleFor: (link) => {
			if (!enforced || !link || !link.startsWith("/")) return null;
			const owner = notHeld(moduleForPagePath(link));
			return owner && sharedOpen(sharedModulesForPage(link)) ? owner : null;
		},
	};
}
