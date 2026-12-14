/**
 * @jest-environment jsdom
 */

// SHIELD: super admin — Settings → Super admin shows only for a platform
// administrator of the hosted SaaS. Presentation only: the routes refuse
// everyone else themselves (__tests__/app/api/admin/licenses.test.ts).

import { withoutCloudOnly } from "@/components/(playground)/sidebar/use-nav-items";
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import * as m from "@/constants/messages/en";
import type { SidebarItemProps, SidebarSection } from "@/types/sidebar";

const ISSUER = "/settings/super-admin/licenses";

const settingsGroups = (items: SidebarItemProps[]) =>
	(items.find((item): item is SidebarSection => item.type === "section" && item.page === "/settings")?.groups || []).filter(
		(group) => group.children.length
	);
const links = (items: SidebarItemProps[]) => settingsGroups(items).flatMap((group) => group.children.map((child) => child.link));

describe("Settings → Super admin", () => {
	it("is a Settings group of its own, named Super admin", () => {
		const group = settingsGroups(SIDEBAR_ITEMS_V2).find((g) => g.children.some((child) => child.link === ISSUER));
		expect(group?.title).toBe(m.NAV_SETTINGS_SUPER_ADMIN);
		expect(group?.children.every((child) => child.platformAdminOnly)).toBe(true);
	});

	it("shows only to a platform administrator in the cloud", () => {
		expect(links(withoutCloudOnly(SIDEBAR_ITEMS_V2, true, false, false, true))).toContain(ISSUER);
		// An organisation owner in the cloud: not a platform administrator.
		expect(links(withoutCloudOnly(SIDEBAR_ITEMS_V2, true, false, false, false))).not.toContain(ISSUER);
		expect(links(withoutCloudOnly(SIDEBAR_ITEMS_V2, true, true, false, false))).not.toContain(ISSUER);
		// Self-hosted and other installs.
		expect(links(withoutCloudOnly(SIDEBAR_ITEMS_V2, false, true, false, true))).not.toContain(ISSUER);
		expect(settingsGroups(withoutCloudOnly(SIDEBAR_ITEMS_V2, true, false, false, false)).map((g) => g.title)).not.toContain(m.NAV_SETTINGS_SUPER_ADMIN);
	});

	// SHIELD: customer portal — its customers and support inbox sit in the same group, with the same gating.
	it("holds the portal customers and support inbox, for platform administrators in the cloud only", () => {
		const portalLinks = ["/settings/super-admin/portal-customers", "/settings/super-admin/support", "/settings/super-admin/trust-center"];
		const group = settingsGroups(SIDEBAR_ITEMS_V2).find((g) => g.title === m.NAV_SETTINGS_SUPER_ADMIN);
		expect(group?.children.map((child) => child.link)).toEqual(expect.arrayContaining(portalLinks));
		expect(links(withoutCloudOnly(SIDEBAR_ITEMS_V2, true, false, false, true))).toEqual(expect.arrayContaining(portalLinks));
		for (const link of portalLinks) {
			expect(links(withoutCloudOnly(SIDEBAR_ITEMS_V2, true, false, false, false))).not.toContain(link);
			expect(links(withoutCloudOnly(SIDEBAR_ITEMS_V2, false, true, false, true))).not.toContain(link);
		}
	});
});

// SHIELD: security — in the cloud the OpAMP server's collectors are Shield360's
// own ingest collectors, so OTel collectors shows only to a platform
// administrator there; an installed deployment owns its collectors and keeps
// the link. The routes refuse everyone else themselves
// (__tests__/app/api/fleet-hub/platform-only.test.ts).
// SHIELD: OTel collectors sits in Settings → Data now.
describe("Settings → OTel collectors", () => {
	const FLEET = "/fleet-hub";
	const all = (items: SidebarItemProps[]): string[] =>
		items.flatMap((item) =>
			item.type === "section"
				? all([...((item.children || []) as SidebarItemProps[]), ...((item as SidebarSection).groups || []).flatMap((group) => group.children as SidebarItemProps[])])
				: [item.link || "", ...all(((item as { children?: SidebarItemProps[] }).children || []) as SidebarItemProps[])]
		);

	it("is hidden from an organization owner in the cloud, and shown to a platform administrator", () => {
		expect(all(withoutCloudOnly(SIDEBAR_ITEMS_V2, true, false, false, false))).not.toContain(FLEET);
		expect(all(withoutCloudOnly(SIDEBAR_ITEMS_V2, true, false, false, true))).toContain(FLEET);
	});

	it("stays for installed deployments", () => {
		expect(all(withoutCloudOnly(SIDEBAR_ITEMS_V2, false, true, false, false))).toContain(FLEET);
		expect(all(withoutCloudOnly(SIDEBAR_ITEMS_V2, false, false, false, false))).toContain(FLEET);
	});
});
