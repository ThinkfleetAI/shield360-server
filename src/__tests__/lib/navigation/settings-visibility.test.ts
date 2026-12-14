/**
 * @jest-environment jsdom
 */

// SHIELD: Settings by subscription — on the hosted SaaS the Settings menu
// lists what the organisation's plan includes and leaves the rest out; a
// self-hosted deployment's menu is unchanged. The rules come from the module
// routes (lib/modules/routes.ts), the plan's sold features
// (lib/base316/plans.ts SOLD_FEATURES routePrefixes, as the access snapshot
// reads them) and the endpoint-side list (lib/navigation/settings-visibility.ts).

import { visibleNavItems, withoutCloudOnly } from "@/components/(playground)/sidebar/use-nav-items";
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import { SOLD_FEATURES, planIncludes, type PlanKey } from "@/lib/base316/plans";
import { MODULE_IDS, type ModuleId } from "@/lib/modules/catalog";
import { moduleAccessOf } from "@/lib/modules/access";
import { isHostedSettingHidden } from "@/lib/navigation/settings-visibility";
import type { SidebarItemProps, SidebarSection } from "@/types/sidebar";

const settingsLinks = (items: SidebarItemProps[]) =>
	(items.find((item): item is SidebarSection => item.type === "section" && item.page === "/settings")?.groups || []).flatMap((group) =>
		group.children.map((child) => child.link as string)
	);

/** What lib/base316/access-snapshot.ts sends: the routes of every sold feature the plan or modules leave out. */
const lockedPrefixesFor = (plan: PlanKey, held: readonly ModuleId[], discover: readonly ModuleId[]) =>
	SOLD_FEATURES.filter(
		(feature) =>
			!(
				planIncludes(plan, feature.id) !== false &&
				(feature.module === "core" || held.includes(feature.module) || (Boolean(feature.discovery) && discover.includes(feature.module)))
			)
	).flatMap((feature) => feature.routePrefixes || []);

const hosted = (plan: PlanKey, granted: readonly ModuleId[], discover: readonly ModuleId[] = ["security"]) =>
	settingsLinks(
		visibleNavItems({
			navV2: true,
			isCloud: true,
			licenseRequired: false,
			inDemo: false,
			platformAdmin: false,
			moduleAccess: moduleAccessOf({ enforced: true, granted: [...granted], discover: [...discover], channel: "hosted", auditor: false, grants: [] }),
			lockedRoutePrefixes: lockedPrefixesFor(plan, granted, discover),
		})
	);

// Every plan, Free included.
const ALWAYS = [
	"/organisation",
	"/organisation/projects",
	"/settings/team",
	"/settings/billing",
	"/settings/data-retention",
	// SHIELD: spam filters (#873) — on every plan, like data retention.
	"/settings/spam-filters",
	"/connectors",
	"/settings/ai-providers",
	"/settings/api-keys",
	// SHIELD: browser monitoring — public keys for the Web SDK, on every plan.
	"/settings/browser-keys",
	"/openapi-spec",
	"/settings/profile",
];
const SECURITY = ["/settings/ai-accounts", "/settings/email-safety", "/settings/integrations/siem", "/settings/integrations/firewalls", "/settings/analyst"];
const ENTERPRISE_ONLY = ["/organisation/security", "/settings/true-up", "/settings/managed-service"];

describe("hosted Settings by subscription", () => {
	it("shows Free the basics and Deployment, and leaves out Security's settings, SSO, True-up and Managed service", () => {
		const links = hosted("personal", ["developer", "observability"]);
		expect([...links].sort()).toEqual([...ALWAYS, "/settings/collection"].sort());
	});

	it("shows a paid tier with every module its Security settings, but not the Enterprise-only entries", () => {
		const links = hosted("team", MODULE_IDS, []);
		expect([...links].sort()).toEqual([...ALWAYS, "/settings/collection", ...SECURITY].sort());
	});

	it("shows a paid tier without Security its basics and Deployment only", () => {
		const links = hosted("team", ["developer", "observability", "finance"]);
		expect([...links].sort()).toEqual([...ALWAYS, "/settings/collection"].sort());
	});

	it("shows Enterprise everything, SSO, True-up and Managed service included", () => {
		const links = hosted("enterprise", MODULE_IDS, []);
		expect([...links].sort()).toEqual([...ALWAYS, "/settings/collection", ...SECURITY, ...ENTERPRISE_ONLY].sort());
	});

	it("leaves Deployment out for an organization with nothing on endpoints (app observability only)", () => {
		const links = hosted("team", ["observability"]);
		expect(links).not.toContain("/settings/collection");
		expect(links).not.toContain("/settings/collection?tab=edge");
		expect([...links].sort()).toEqual([...ALWAYS].sort());
	});

	it("keeps Deployment for any module that reports from devices", () => {
		for (const held of ["developer", "finance", "security"] as ModuleId[]) {
			expect(hosted("team", [held])).toContain("/settings/collection");
		}
	});

	it("reads a Developer grant from before the split as holding Observability on the client too", () => {
		const access = moduleAccessOf({ enforced: true, granted: ["developer"], channel: "hosted", auditor: false, grants: [] });
		expect(access.lockedModuleFor("/telemetry")).toBeNull();
		expect(access.lockedModuleFor("/prompt-hub")).toBeNull();
		const appsOnly = moduleAccessOf({ enforced: true, granted: ["observability"], channel: "hosted", auditor: false, grants: [] });
		expect(appsOnly.lockedModuleFor("/telemetry")).toBeNull();
		expect(appsOnly.lockedModuleFor("/coding-agents")).toBe("developer");
		expect(appsOnly.lockedModuleFor("/ai-code")).toBe("developer");
	});

	it("leaves the rest of the navigation alone: other sections still show locked links", () => {
		const items = visibleNavItems({
			navV2: true,
			isCloud: true,
			licenseRequired: false,
			inDemo: false,
			platformAdmin: false,
			moduleAccess: moduleAccessOf({ enforced: true, granted: ["developer", "observability"], discover: ["security"], channel: "hosted", auditor: false, grants: [] }),
			lockedRoutePrefixes: lockedPrefixesFor("personal", ["developer", "observability"], ["security"]),
		});
		const all = JSON.stringify(items.filter((item) => item.type === "section" && !item.page));
		expect(all).toContain("/compliance/controls");
		expect(all).toContain("/costs");
	});
});

describe("self-hosted Settings", () => {
	it("is unchanged, whatever the licence grants", () => {
		const base = withoutCloudOnly(SIDEBAR_ITEMS_V2, false, true, false, false);
		const items = visibleNavItems({
			navV2: true,
			isCloud: false,
			licenseRequired: true,
			inDemo: false,
			platformAdmin: false,
			moduleAccess: moduleAccessOf({ enforced: true, granted: ["compliance"], channel: "self-hosted", auditor: false, grants: [] }),
			lockedRoutePrefixes: [],
		});
		expect(settingsLinks(items)).toEqual(settingsLinks(base));
		for (const link of [...SECURITY, ...ENTERPRISE_ONLY, "/settings/collection", "/settings/license"]) expect(settingsLinks(items)).toContain(link);
	});

	it("and where modules are not sold at all", () => {
		const base = withoutCloudOnly(SIDEBAR_ITEMS_V2, false, false, false, false);
		const items = visibleNavItems({
			navV2: true,
			isCloud: false,
			licenseRequired: false,
			inDemo: false,
			platformAdmin: false,
			moduleAccess: moduleAccessOf(undefined),
			lockedRoutePrefixes: [],
		});
		expect(settingsLinks(items)).toEqual(settingsLinks(base));
	});
});

describe("isHostedSettingHidden", () => {
	const access = { lockedModuleFor: () => null, lockedRoutePrefixes: ["/organisation/security"], holds: () => false };
	it("matches a feature's route and what is beneath it, ignoring a query", () => {
		expect(isHostedSettingHidden("/organisation/security", access)).toBe(true);
		expect(isHostedSettingHidden("/organisation/security?tab=scim", access)).toBe(true);
		expect(isHostedSettingHidden("/organisation", access)).toBe(false);
		expect(isHostedSettingHidden("https://docs.shield360.ai/", access)).toBe(false);
		expect(isHostedSettingHidden(undefined, access)).toBe(false);
	});
});

describe("the sold features behind Settings", () => {
	it("puts SSO, True-up and Managed service on Enterprise, with the Settings routes they hide", () => {
		const routes = (id: string) => SOLD_FEATURES.find((feature) => feature.id === id);
		expect(routes("single_sign_on")).toMatchObject({ plan: "enterprise", module: "core", routePrefixes: ["/organisation/security"] });
		expect(routes("usage_true_up")).toMatchObject({ plan: "enterprise", module: "core", routePrefixes: ["/settings/true-up"] });
		expect(routes("managed_service")).toMatchObject({ plan: "enterprise", module: "core", routePrefixes: ["/settings/managed-service"] });
		for (const plan of ["personal", "team"] as PlanKey[]) {
			expect(lockedPrefixesFor(plan, MODULE_IDS, [])).toEqual(expect.arrayContaining(ENTERPRISE_ONLY));
		}
		expect(lockedPrefixesFor("enterprise", MODULE_IDS, [])).toEqual([]);
	});
});
