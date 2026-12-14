"use client";

// SHIELD: what the collector detail page shows when the collector cannot be
// loaded, instead of an empty content area.
import Link from "next/link";
import { ArrowLeft, RefreshCw, ServerOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import OpenTelemetrySvg from "@/components/svg/opentelemetry";
import getMessage from "@/constants/messages";

export default function AgentUnavailable({
	message,
	onRetry,
	isRetrying = false,
}: {
	message?: string | null;
	onRetry: () => void;
	isRetrying?: boolean;
}) {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_MONITOR}
				title={m.FEATURE_FLEET_HUB}
				icon={<OpenTelemetrySvg className="h-4 w-4" />}
				tone="border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300"
			/>
			<div className="flex grow items-center justify-center p-4">
				<div
					role="alert"
					className="flex w-full max-w-md flex-col items-center gap-3 rounded-lg border-2 border-dashed border-stone-300 p-6 text-center dark:border-stone-700"
				>
					<div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
						<ServerOff className="h-6 w-6 text-primary" />
					</div>
					<h3 className="text-lg font-semibold text-stone-900 dark:text-stone-300">
						{m.FLEET_HUB_AGENT_UNAVAILABLE_TITLE}
					</h3>
					<p className="text-sm text-stone-500 dark:text-stone-400">
						{message || m.FLEET_HUB_AGENT_LOAD_FAILED}
					</p>
					<div className="flex items-center gap-2 pt-2">
						<Button variant="outline" size="sm" asChild>
							<Link href="/fleet-hub">
								<ArrowLeft className="mr-1 h-3.5 w-3.5" />
								{m.FLEET_HUB_BACK_TO_LIST}
							</Link>
						</Button>
						<Button size="sm" onClick={onRetry} disabled={isRetrying}>
							<RefreshCw className={`mr-1 h-3.5 w-3.5 ${isRetrying ? "animate-spin" : ""}`} />
							{m.FLEET_HUB_RETRY}
						</Button>
					</div>
				</div>
			</div>
		</div>
	);
}
