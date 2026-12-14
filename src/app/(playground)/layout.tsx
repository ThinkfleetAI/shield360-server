import { Suspense } from "react";
import ClickhouseConnectivityWrapper from "@/components/(playground)/clickhouse-connectivity-wrapper";
import WorkspaceSetupGate from "@/components/(playground)/workspace-setup-gate";
import { TooltipProvider } from "@/components/ui/tooltip";
import CustomPostHogProvider from "@/components/(playground)/posthog";
import { isTelemetryEnabled } from "@/constants/posthog";
import PostHogScope from "@/components/(playground)/posthog-scope";
import NavigationEvents from "@/components/common/navigation-events";
import AppInit from "@/components/common/app-init";
import { PortalProvider } from "@/components/(playground)/header-portal";
import PlaygroundShell from "@/components/(playground)/playground-shell";
import {
	EnterpriseFeatureAccessProvider,
	EnterpriseFeatureRouteGate,
} from "@/components/enterprise-feature-access-provider";
import { getEnterpriseFeatureAccessSnapshot } from "@/lib/enterprise-feature-access";
// SHIELD: licensing — the licence banner and sidebar entry on self-hosted installs.
import { LicenseStatusProvider } from "@/components/(playground)/license/license-status-provider";
import { getLicenseBannerStatus, licenseRequired } from "@/lib/licensing/status";
// SHIELD: navigation v2 — the seven-group sidebar, off unless SHIELD360_NAV_V2 is set.
import { NavVersionProvider } from "@/components/(playground)/sidebar/nav-version";
import { navV2Enabled } from "@/lib/navigation/nav-v2-flag";
// SHIELD: workspaces — one workspace at a time; SHIELD360_WORKSPACES=off shows the whole menu.
import { WorkspacesProvider } from "@/components/(playground)/workspaces/workspace-context";
import { workspacesEnabled } from "@/lib/workspaces/flag";
// SHIELD: demo — the read-only demo banner.
import { DemoProvider } from "@/components/(playground)/demo/demo-banner";
import { getDemoSnapshot } from "@/lib/demo/snapshot";
// SHIELD: super admin — the Settings → Super admin group, for platform administrators in the cloud.
import { PlatformAdminProvider } from "@/components/(playground)/super-admin/platform-admin-provider";
import { canIssueLicenses } from "@/lib/licensing/issuer-access";

export default async function PlaygroundLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	const telemetryEnabled = isTelemetryEnabled();
	const enterpriseFeatureAccess = await getEnterpriseFeatureAccessSnapshot();
	// SHIELD: licensing — null everywhere but SHIELD360_DEPLOYMENT=self-hosted.
	const licenseSnapshot = licenseRequired()
		? { required: true, banner: await getLicenseBannerStatus() }
		: null;
	// SHIELD: demo — null unless the current organisation is the demo.
	const demoSnapshot = await getDemoSnapshot();
	// SHIELD: super admin — false everywhere but the cloud edition.
	const platformAdmin = await canIssueLicenses();

	return (
		<CustomPostHogProvider telemetryEnabled={telemetryEnabled}>
			<TooltipProvider>
				<EnterpriseFeatureAccessProvider snapshot={enterpriseFeatureAccess}>
					<PortalProvider>
						<LicenseStatusProvider snapshot={licenseSnapshot}>
							<NavVersionProvider navV2={navV2Enabled()}>
								<WorkspacesProvider enabled={navV2Enabled() && workspacesEnabled()}>
								<DemoProvider snapshot={demoSnapshot}>
									<PlatformAdminProvider platformAdmin={platformAdmin}>
										<PlaygroundShell>
											<ClickhouseConnectivityWrapper>
												{/* SHIELD: plans — no database yet: off to Home, which sets it up. */}
												<WorkspaceSetupGate>
													<EnterpriseFeatureRouteGate>
														{children}
													</EnterpriseFeatureRouteGate>
												</WorkspaceSetupGate>
											</ClickhouseConnectivityWrapper>
										</PlaygroundShell>
									</PlatformAdminProvider>
								</DemoProvider>
								</WorkspacesProvider>
							</NavVersionProvider>
						</LicenseStatusProvider>
					</PortalProvider>
				</EnterpriseFeatureAccessProvider>
			</TooltipProvider>
			<Suspense fallback={null}>
				<NavigationEvents />
				<AppInit />
				<PostHogScope />
			</Suspense>
		</CustomPostHogProvider>
	);
}
