"use client";

import { Suspense, type ReactNode } from "react";
import Sidebar from "@/components/(playground)/sidebar";
import SidebarBrand from "@/components/(playground)/sidebar-brand";
import { HeaderContextRow } from "@/components/(playground)/header";
// SHIELD: breadcrumbs sit below the header, not in it.
import HeaderBreadcrumbs from "@/components/(playground)/header-breadcrumbs";
import {
	SidebarLayoutProvider,
	useSidebarLayout,
} from "@/components/(playground)/sidebar-layout-context";
import { cn } from "@/lib/utils";
// SHIELD: licensing — a notice when a self-hosted licence needs attention.
import LicenseBanner from "@/components/(playground)/license/license-banner";
// SHIELD: data retention — the notice that content is no longer stored by default.
import { DataRetentionNotice } from "@/components/(playground)/data-retention/data-retention-status";
// SHIELD: demo — the read-only demo notice.
import DemoBanner from "@/components/(playground)/demo/demo-banner";
// SHIELD: navigation v2 — a hub's tabs above its pages, and the settings menu.
import HubTabs from "@/components/(playground)/hub-tabs";
import SettingsNav from "@/components/(playground)/settings-nav";
// SHIELD: Rex panel — Rex beside every page (header button, ⌘J).
import RexPanelHost from "@/components/(playground)/rex-panel/rex-panel-host";

function PlaygroundShellFrame({ children }: { children: ReactNode }) {
	const { sidebarWidthClass } = useSidebarLayout();

	return (
		<div className="flex h-screen w-full flex-col overflow-hidden border border-border-secondary bg-bg-primary">
			<div className="flex shrink-0 border-b border-border-secondary">
				<div
					className={cn(
						"relative shrink-0 border-r border-border-secondary",
						sidebarWidthClass
					)}
				>
					<SidebarBrand />
				</div>
				<HeaderContextRow />
			</div>
			<div className="flex min-h-0 flex-1">
				<div
					className={cn(
						"relative z-30 flex shrink-0 flex-col border-r border-border-secondary",
						sidebarWidthClass
					)}
				>
					<Sidebar />
				</div>
				<div className="flex min-w-0 flex-1 flex-col">
					<HeaderBreadcrumbs />
					<DemoBanner />
					<LicenseBanner />
					<DataRetentionNotice />
					<HubTabs />
					{/* SHIELD: a page taller than the screen scrolls here; pages with their own scroll area fill it exactly and are unaffected. */}
					<main className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
						<SettingsNav>{children}</SettingsNav>
					</main>
				</div>
			</div>
		</div>
	);
}

export default function PlaygroundShell({ children }: { children: ReactNode }) {
	return (
		<SidebarLayoutProvider>
			<PlaygroundShellFrame>{children}</PlaygroundShellFrame>
			<Suspense fallback={null}>
				<RexPanelHost />
			</Suspense>
		</SidebarLayoutProvider>
	);
}
