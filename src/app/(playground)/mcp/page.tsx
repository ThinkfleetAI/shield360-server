"use client";

// SHIELD: MCP — the servers behind the Shield360 MCP gateway, their workspaces
// and the servers already configured on the organization's computers. Which
// agents may use them stays in Security → Agent access.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Waypoints } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import McpServicesPanel, { type McpService, type ServicePrefill } from "@/components/(playground)/agent-access/mcp-services-panel";
import McpDiscoveryPanel from "@/components/(playground)/agent-access/mcp-discovery-panel";
import WorkspacesPanel from "@/components/(playground)/agent-access/workspaces-panel";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type Tab = "servers" | "workspaces";
const TABS: Tab[] = ["servers", "workspaces"];

const TONE =
	"border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/70 dark:bg-violet-950/40 dark:text-violet-300";
const ACTIVE =
	"border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200";

export default function McpPage() {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const tab = TABS.find((t) => t === params.get("tab")) || "servers";
	const services = useFetchWrapper<McpService[]>();
	const [gatewayUrl, setGatewayUrl] = useState("/api/mcp");
	const [prefill, setPrefill] = useState<ServicePrefill | null>(null);

	const loadServices = useCallback(() => {
		services.fireRequest({ requestType: "GET", url: "/api/agent-access/mcp-services", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => {
		loadServices();
		setGatewayUrl(`${window.location.origin}/api/mcp`);
	}, [loadServices]);

	const serviceRows = Array.isArray(services.data) ? services.data : [];
	const labels: Record<Tab, string> = { servers: m.MCP_TAB_SERVERS, workspaces: m.AGENT_ACCESS_TAB_WORKSPACES };

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.NAV_GROUP_BUILD}
				title={m.MCP_NAV}
				description={m.MCP_DESCRIPTION}
				icon={<Waypoints className="h-4 w-4" />}
				tone={TONE}
				actions={
					<div className="flex items-center gap-2">
						{TABS.map((t) => (
							<button
								key={t}
								type="button"
								onClick={() => router.replace(t === "servers" ? "/mcp" : `/mcp?tab=${t}`, { scroll: false })}
								className={`rounded-md border px-2.5 py-1.5 text-xs font-medium ${
									tab === t
										? ACTIVE
										: "border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300"
								}`}
							>
								{labels[t]}
							</button>
						))}
					</div>
				}
			/>
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
				<span>
					{m.AGENT_ACCESS_GATEWAY_URL}: <span className="font-mono text-stone-800 dark:text-stone-200">{gatewayUrl}</span>
				</span>
				<Link href="/agent-access" className="font-medium text-violet-700 hover:underline dark:text-violet-300">
					{m.NAV_V2_AGENT_ACCESS}
				</Link>
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{tab === "servers" && <McpDiscoveryPanel onAdd={setPrefill} />}
				{tab === "servers" && <McpServicesPanel services={serviceRows} reload={loadServices} prefill={prefill} onPrefillUsed={() => setPrefill(null)} />}
				{tab === "workspaces" && <WorkspacesPanel services={serviceRows} gatewayUrl={gatewayUrl} />}
			</div>
		</div>
	);
}
