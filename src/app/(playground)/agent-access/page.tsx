"use client";

// Agent access: which AI agents may use which tools and knowledge, through the
// Shield360 MCP gateway — deny by default, granted here, every use recorded.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Plug } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import AccessReviewPanel from "@/components/(playground)/agent-access/access-review-panel";
import ActivityPanel from "@/components/(playground)/agent-access/activity-panel";
import AgentsPanel from "@/components/(playground)/agent-access/agents-panel";
import { type McpService } from "@/components/(playground)/agent-access/mcp-services-panel";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

// SHIELD: MCP servers and workspaces have their own page, /mcp; old links land there.
type Tab = "agents" | "activity";
const TABS: Tab[] = ["agents", "activity"];
const MOVED_TO_MCP: Record<string, string> = { services: "/mcp", workspaces: "/mcp?tab=workspaces" };

const TONE =
	"border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/70 dark:bg-violet-950/40 dark:text-violet-300";
const ACTIVE =
	"border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200";

export default function AgentAccessPage() {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const tab = TABS.find((t) => t === params.get("tab")) || "agents";
	const moved = MOVED_TO_MCP[params.get("tab") || ""];
	useEffect(() => {
		if (moved) router.replace(moved);
	}, [moved, router]);
	const services = useFetchWrapper<McpService[]>();
	const [gatewayUrl, setGatewayUrl] = useState("/api/mcp");

	const loadServices = useCallback(() => {
		services.fireRequest({ requestType: "GET", url: "/api/agent-access/mcp-services", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => {
		loadServices();
		setGatewayUrl(`${window.location.origin}/api/mcp`);
	}, [loadServices]);

	const serviceRows = Array.isArray(services.data) ? services.data : [];
	const labels: Record<Tab, string> = {
		agents: m.AGENT_ACCESS_TAB_AGENTS,
		activity: m.AGENT_ACCESS_TAB_ACTIVITY,
	};

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.NAV_GROUP_PROTECT}
				title={m.FEATURE_AGENT_ACCESS}
				icon={<Plug className="h-4 w-4" />}
				tone={TONE}
				actions={
					<div className="flex items-center gap-2">
						{TABS.map((t) => (
							<button
								key={t}
								type="button"
								onClick={() => router.replace(t === "agents" ? "/agent-access" : `/agent-access?tab=${t}`, { scroll: false })}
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
				<Link href="/mcp" className="font-medium text-violet-700 hover:underline dark:text-violet-300">
					{m.AGENT_ACCESS_MANAGE_MCP}
				</Link>
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{tab === "agents" && <AccessReviewPanel />}
				{tab === "agents" && <AgentsPanel services={serviceRows} onServicesStale={loadServices} />}
				{tab === "activity" && <ActivityPanel />}
			</div>
		</div>
	);
}
