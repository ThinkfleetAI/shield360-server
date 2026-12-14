import type { ModuleId } from "@/lib/modules/catalog";
import type { SidebarActionItem, SidebarItemProps } from "@/types/sidebar";

// SHIELD: Settings by subscription — on the hosted SaaS, the Settings menu
// lists what the organisation's subscription includes, and leaves the rest out
// (rather than showing it locked, as the sidebar does). Self-hosted and
// community builds are not filtered here. Pure; presentation only — every
// page's routes refuse through the module gate (lib/modules/enforcement.ts)
// or the plan's feature gate (withRouteAccess `feature`).
//
//   every plan       Organization, Projects, Team, Billing, Profile, API keys,
//                    API reference, AI providers, Connectors, Data retention
//                    (core in lib/modules/routes.ts)
//   a module         AI accounts, AI analyst, SIEM (Security), by route
//                    (routes.ts; lib/modules/access.ts lockedModuleFor)
//   endpoint side    Deployment: core in routes.ts, since collectors read its
//                    APIs at run time and a self-hosted licence must keep it;
//                    shown with any module that works from enrolled devices
//                    (HOSTED_SETTINGS_ANY_MODULE)
//   a sold feature   Security (SSO), True-up, Managed service: the routes of
//                    a feature the plan leaves out (lib/base316/plans.ts
//                    SOLD_FEATURES routePrefixes; Enterprise for all three)

/**
 * Settings pages that only mean something with enrolled devices: on the
 * hosted SaaS they are listed when the organisation holds any of these.
 * Developer's coding agents, Finance's monitored employees and Security's
 * visibility all report from collectors and browser extensions; an
 * organisation with only app observability (the SDK) or Compliance has
 * nothing to deploy.
 */
export const HOSTED_SETTINGS_ANY_MODULE: Readonly<Record<string, readonly ModuleId[]>> = Object.freeze({
	"/settings/collection": Object.freeze(["developer", "finance", "security"] as ModuleId[]),
});

export type HostedSettingsAccess = {
	/** The module a page belongs to and the organisation lacks, else null (lib/modules/access.ts). */
	lockedModuleFor: (link: string) => ModuleId | null;
	/** Routes of sold features the plan leaves out (the access snapshot's lockedRoutePrefixes). */
	lockedRoutePrefixes: readonly string[];
	/** Whether the organisation holds a module. */
	holds: (module: ModuleId) => boolean;
};

const bare = (link: string) => link.split(/[?#]/)[0];

/** Whether a Settings link is left out of a hosted organisation's menu. */
export function isHostedSettingHidden(link: string | undefined, access: HostedSettingsAccess): boolean {
	if (!link || !link.startsWith("/")) return false;
	const path = bare(link);
	if (access.lockedModuleFor(path)) return true;
	if (access.lockedRoutePrefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return true;
	const anyOf = HOSTED_SETTINGS_ANY_MODULE[path];
	return Boolean(anyOf && !anyOf.some((module) => access.holds(module)));
}

/**
 * The navigation with the Settings menu (the section that is one page) cut
 * to what a hosted organisation's subscription includes. Other sections are
 * untouched: their links show locked with an upsell instead.
 */
export function withoutUnsubscribedSettings(items: SidebarItemProps[], access: HostedSettingsAccess): SidebarItemProps[] {
	const keep = (item: SidebarActionItem) => !isHostedSettingHidden(item.link, access);
	return items.map((item) => {
		if (item.type !== "section" || !item.page) return item;
		return {
			...item,
			...(item.children ? { children: item.children.filter(keep) } : {}),
			...(item.groups ? { groups: item.groups.map((group) => ({ ...group, children: group.children.filter(keep) })) } : {}),
		};
	});
}
