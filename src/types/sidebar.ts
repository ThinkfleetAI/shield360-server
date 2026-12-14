import { ReactElement } from "react";

export type SidebarGroup = {
	title: string;
	children: SidebarActionItem[];
}

export type SidebarSection = {
	title: string;
	type: "section";
	collapsible?: boolean;
	className?: string;
	icon?: ReactElement;
	children?: SidebarActionItem[];
	/**
	 * When set, the section's panel shows its items under grouped sub-headers
	 * instead of as a flat list.
	 */
	groups?: SidebarGroup[];
	/** SHIELD: navigation v2 — a stable id for the group (collapse state, slots). */
	id?: string;
	/** SHIELD: navigation v2 — starts folded in the expanded sidebar (Build, Govern, Spend). */
	defaultCollapsed?: boolean;
	/**
	 * SHIELD: navigation v2 — the group is one sidebar link to this page, and
	 * its entries become that page's own sub-menu (Settings).
	 */
	page?: string;
	/** SHIELD: navigation v4 — the heading above a group shown as one page (Manage above Settings). */
	heading?: string;
}

export type SidebarActionItem = {
	// className?: string;
	component?: ReactElement;
	icon?: ReactElement;
	text: string;
	link?: string;
	onClick?: any;
	target?: string;
	type: "action";
	/**
	 * Sub-links of this one. In navigation v2 they are the tabs of a hub: the
	 * sidebar shows only this link, and the page shows a tab per child.
	 */
	children?: SidebarActionItem[];
	/** SHIELD: navigation v2 — this link's own label in its hub's tab bar. */
	tabText?: string;
	/** SHIELD: navigation v2 — the settings page for this hub, shown as a gear by its tabs. */
	settingsLink?: string;
	/**
	 * SHIELD: navigation v2 — places inside this page (its own tabs) that the
	 * command palette lists, without a sidebar entry of their own.
	 */
	shortcuts?: { text: string; link: string }[];
	/** Other paths that count as this item being open (a list's detail pages). */
	activePaths?: string[];
	/**
	 * Only in the hosted edition. Tenancy, plans and invoices live in Base316,
	 * so an installed deployment has no such thing and must not be shown a link
	 * to somebody else's billing.
	 */
	cloudOnly?: boolean;
	/**
	 * SHIELD: only where a licence is required (SHIELD360_DEPLOYMENT=self-hosted).
	 * Our SaaS and other installs have no licence to show.
	 */
	licenseOnly?: boolean;
	/**
	 * SHIELD: usage true-up — only where something is bought: the hosted
	 * edition (as cloudOnly) or where a licence is required (as licenseOnly).
	 */
	billedOnly?: boolean;
	/**
	 * SHIELD: super admin — only for a platform administrator of the hosted
	 * SaaS (SHIELD360_PLATFORM_ADMIN_USER_IDS, cloud edition). Presentation only.
	 */
	platformAdminOnly?: boolean;
	/**
	 * SHIELD: security — in the cloud edition, only for a platform administrator;
	 * everywhere else, as usual. For pages over Shield360's own infrastructure,
	 * which an installed deployment owns. Presentation only.
	 */
	cloudPlatformAdminOnly?: boolean;
	/**
	 * SHIELD: demo — left out of the navigation in the public demo, where the
	 * page has nothing to show (it renders a demo notice if opened directly).
	 */
	hiddenInDemo?: boolean;
	/**
	 * SHIELD: workspace isolation — a workspace's own copy of a page another
	 * owns (Security's logs and traces): only in that workspace's menu, never
	 * in the whole menu shown when workspaces are off.
	 */
	workspaceOnly?: boolean;
}

export type SidebarItemProps = SidebarActionItem | SidebarSection;