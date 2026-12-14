"use client";

/**
 * SHIELD: AI app prompt checks — on the WAF tab, every route whose prompts
 * Edge checks, with the mode in force and where it was set, including routes
 * set only in Edge's own file (reported in Edge's heartbeat, 1.0.11+). Each
 * route opens its findings. Presentation only; changing a route's checks is
 * in Route overrides below.
 */

import Link from "next/link";
import type { EdgeOverview } from "@/components/(playground)/waf-rasp/use-edge-overview";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { aiAppChecks } from "@/lib/platform/edge/ai-app-status";
import { runtimeEventsHref } from "@/lib/security/runtime-events/shared";
import { cn } from "@/lib/utils";

const HINT = "text-xs text-stone-500 dark:text-stone-400";
const TONE: Record<string, string> = { block: "text-emerald-700 dark:text-emerald-400", monitor: "text-amber-700 dark:text-amber-400", off: "text-stone-500" };

export default function AiAppChecks({ overview }: { overview: EdgeOverview }) {
	const m = getMessage();
	const { settings, instances } = overview;
	if (!settings || !instances) return null;
	const { rows, olderEdge } = aiAppChecks(instances, settings.waf.routes);

	return (
		<section aria-labelledby="ai-app-checks-title" className="flex flex-col gap-2 rounded-md border border-stone-200 p-4 dark:border-stone-800" data-testid="ai-app-checks">
			<div className="flex flex-col gap-0.5">
				<h3 id="ai-app-checks-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
					{m.EDGE_AI_APP_STATUS_TITLE}
				</h3>
				<p className={HINT}>{m.EDGE_AI_APP_STATUS_INTRO}</p>
			</div>
			{rows.length === 0 ? (
				<p className={HINT}>{olderEdge ? m.EDGE_AI_APP_STATUS_OLDER_EDGE : m.EDGE_AI_APP_STATUS_NONE}</p>
			) : (
				<>
					<Table className="text-xs">
						<TableHeader>
							<TableRow>
								<TableHead>{m.EDGE_AI_APP_STATUS_COL_ROUTE}</TableHead>
								<TableHead>{m.EDGE_AI_APP_STATUS_COL_MODE}</TableHead>
								<TableHead>{m.EDGE_AI_APP_STATUS_COL_SET_IN}</TableHead>
								<TableHead className="text-right">{m.EDGE_AI_APP_STATUS_COL_FINDINGS}</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{rows.map((r) => (
								<TableRow key={r.route} data-testid="ai-app-check-row">
									<TableCell className="font-mono">{r.route}</TableCell>
									<TableCell className={cn("font-medium", r.mode ? TONE[r.mode] : "text-stone-500")}>
										{r.mode ? m.EDGE_AI_APP_STATUS_MODE[r.mode] : m.EDGE_AI_APP_STATUS_NOT_REPORTED}
										{r.mismatch ? <span className="ml-1 font-normal text-amber-700 dark:text-amber-400">{m.EDGE_AI_APP_STATUS_MISMATCH}</span> : null}
									</TableCell>
									<TableCell>{m.EDGE_AI_APP_STATUS_SET_IN[r.setIn]}</TableCell>
									<TableCell className="text-right">
										<Link className="text-sky-700 hover:underline dark:text-sky-400" href={runtimeEventsHref("waf", { category: "ai_app", route: r.route, window: "7d" })}>
											{m.EDGE_AI_APP_STATUS_OPEN_FINDINGS}
										</Link>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
					{olderEdge ? <p className={HINT}>{m.EDGE_AI_APP_STATUS_OLDER_EDGE}</p> : null}
				</>
			)}
		</section>
	);
}
