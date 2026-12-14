"use client";

// SHIELD: app limits (SaaS) — /agents for an organisation that holds
// Observability without Security, Free included: the applications it
// connected, one row per app, nothing about agents. The server serves this
// view (app/api/agents/route.ts, lib/platform/agents/applications-only.ts)
// and caps it at the plan's production apps; this page only shows it, says
// how many more there are, and where to get more. Agent detail, tools,
// versions, the graph and live traffic stay Security's.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bot, RefreshCw } from "lucide-react";
import getMessage from "@/constants/messages";
import ConnectionBadge from "@/components/(playground)/agents/connection-badge";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { AGENTS_HEADER_TONE } from "@/components/(playground)/agents/agent-header";
import { MODULE_UPGRADE_ROUTES } from "@/components/module-upgrade-panel";
import type { ApplicationRow } from "@/lib/platform/agents/applications-only";
import NoSdkAgents from "./no-sdk-agents";

type Payload = { data: ApplicationRow[]; applicationsOnly?: { limit: number | null; hidden: number } };
type Load = { status: "loading" } | { status: "error" } | { status: "ready"; payload: Payload };

export default function ApplicationsOnlyView() {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ status: "loading" });

	const refresh = useCallback(() => {
		let cancelled = false;
		setLoad({ status: "loading" });
		fetch("/api/agents?view=inventory")
			.then(async (response) => {
				if (!response.ok) throw new Error(String(response.status));
				const body = (await response.json()) as Payload;
				if (!cancelled) setLoad({ status: "ready", payload: { data: Array.isArray(body.data) ? body.data : [], applicationsOnly: body.applicationsOnly } });
			})
			.catch(() => {
				if (!cancelled) setLoad({ status: "error" });
			});
		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(() => refresh(), [refresh]);

	const hidden = load.status === "ready" ? load.payload.applicationsOnly?.hidden ?? 0 : 0;
	const limit = load.status === "ready" ? load.payload.applicationsOnly?.limit ?? null : null;

	return (
		<div className="flex h-full w-full flex-col overflow-hidden" data-testid="applications-only">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_MONITOR}
				title={m.APPLICATIONS_ONLY_TITLE}
				description={m.APPLICATIONS_ONLY_DESCRIPTION}
				icon={<Bot className="h-4 w-4" />}
				tone={AGENTS_HEADER_TONE}
				actions={
					<div className="flex items-center gap-2">
						<Link href={MODULE_UPGRADE_ROUTES.hosted} className="text-xs font-medium text-primary underline underline-offset-2">
							{m.APPLICATIONS_ONLY_ADD_SECURITY}
						</Link>
						<button
							type="button"
							onClick={refresh}
							disabled={load.status === "loading"}
							aria-label={m.APPLICATIONS_ONLY_RETRY}
							className="flex h-[30px] w-[30px] items-center justify-center rounded-md border border-stone-200 text-stone-500 transition-colors hover:bg-stone-100 hover:text-stone-900 disabled:opacity-50 dark:border-stone-800 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100"
						>
							<RefreshCw className={`h-3.5 w-3.5 ${load.status === "loading" ? "animate-spin" : ""}`} />
						</button>
					</div>
				}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{load.status === "loading" ? (
					<p className="text-sm text-stone-500 dark:text-stone-400" data-testid="applications-only-loading">
						{m.APPLICATIONS_ONLY_LOADING}
					</p>
				) : load.status === "error" ? (
					<div className="flex items-center gap-2 rounded-md bg-red-50 px-4 py-2 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400" role="alert" data-testid="applications-only-error">
						<span>{m.APPLICATIONS_ONLY_LOAD_FAILED}</span>
						<button type="button" onClick={refresh} className="font-medium underline underline-offset-2">
							{m.APPLICATIONS_ONLY_RETRY}
						</button>
					</div>
				) : !load.payload.data.length && !hidden ? (
					<NoSdkAgents />
				) : (
					<>
						<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
							<table className="w-full text-sm" data-testid="applications-only-table">
								<thead className="bg-stone-50 text-left text-xs text-stone-500 dark:bg-stone-900 dark:text-stone-400">
									<tr>
										<th className="px-3 py-2 font-medium">{m.APPLICATIONS_ONLY_COLUMN_NAME}</th>
										<th className="px-3 py-2 font-medium">{m.APPLICATIONS_ONLY_COLUMN_ENVIRONMENT}</th>
										<th className="px-3 py-2 font-medium">{m.APPLICATIONS_ONLY_COLUMN_MODELS}</th>
										<th className="px-3 py-2 text-right font-medium">{m.APPLICATIONS_ONLY_COLUMN_REQUESTS}</th>
										<th className="px-3 py-2 font-medium">{m.AGENTS_COLUMN_CONNECTION}</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-200 dark:divide-stone-800">
									{load.payload.data.map((app) => (
										<tr key={app.name} className="text-stone-700 dark:text-stone-300" data-testid="applications-only-row">
											<td className="px-3 py-2">
												<div className="flex flex-wrap items-center gap-2">
													<span className="font-medium text-stone-900 dark:text-stone-100">{app.name}</span>
													{app.counted ? (
														<span className="rounded-sm border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
															{m.APPLICATIONS_ONLY_COUNTED}
														</span>
													) : null}
												</div>
											</td>
											<td className="px-3 py-2">{app.environments.join(", ")}</td>
											<td className="px-3 py-2">{app.models.join(", ")}</td>
											<td className="px-3 py-2 text-right tabular-nums">{app.requests24h.toLocaleString()}</td>
											<td className="px-3 py-2">
												<ConnectionBadge connection={app.connection} lastActivity={app.lastSeen} />
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
						{hidden > 0 && limit !== null ? (
							<div
								className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
								role="status"
								data-testid="applications-only-hidden"
							>
								<span>{m.APPLICATIONS_ONLY_HIDDEN(hidden, limit)}</span>
								<Link href={MODULE_UPGRADE_ROUTES.hosted} className="font-medium underline underline-offset-2">
									{m.APPLICATIONS_ONLY_SEE_BILLING}
								</Link>
							</div>
						) : null}
					</>
				)}
			</section>
		</div>
	);
}
