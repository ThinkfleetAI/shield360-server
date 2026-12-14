"use client";

/**
 * What the fleet's collectors saw in the selected range: headline numbers, AI
 * responses over time by tool, and where the spend and time went.
 */

import { useNarrowToBucket } from "@/components/charts/narrow-bucket";
import { useCallback, useState, useEffect } from "react";
import {
	Bar,
	BarChart,
	CartesianGrid,
	Legend,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import { Bot, Clock, Coins, Database, FileCode2, Laptop, Users } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatTile, TopTable } from "@/components/(playground)/collector/parts";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { formatCompactNumber } from "@/components/(playground)/manage-dashboard/board-creator/utils/formatters";
import DrilldownPanel, {
	type DrilldownTarget,
} from "@/components/(playground)/collector/drilldown-panel";
import type { Subject } from "@/components/(playground)/collector/subject-filter";
import { seriesColor } from "@/lib/ui/series-colors";
import WeekGrid from "@/components/(playground)/collector/week-grid";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type Summary = {
	machines: number;
	developers: number;
	responses: number;
	output_tokens: number;
	cache_read_tokens: number;
	lines_added: number;
	app_hours: number;
};

type UsageOverTime = {
	tools: string[];
	series: Record<string, string | number>[];
};

type Breakdown = {
	models: { tool: string; model: string; responses: number; output_tokens: number }[];
	projects: { project: string; repository: string; responses: number; output_tokens: number; machines: number }[];
	apps: { app_name: string; hours: number; machines: number }[];
	services: { service: string; hours: number; machines: number }[];
};

type WebsiteTotals = {
	domains: { domain: string; visits: number; people: number }[];
};

const NOBODY: Subject = {};

export default function CollectorOverview({
	subject = NOBODY,
	showWeek = true,
}: {
	subject?: Subject;
	/** Off where the page already shows the week grid in its own section. */
	showWeek?: boolean;
}) {
	// SHIELD: drill-down (drill3) — a usage bar narrows the shared time range to its bucket.
	const narrowToBucket = useNarrowToBucket();
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const [opened, setOpened] = useState<DrilldownTarget | null>(null);
	const pingStatus = useRootStore(getPingStatus);

	const summary = useFetchWrapper<Summary>();
	const usage = useFetchWrapper<UsageOverTime>();
	const breakdown = useFetchWrapper<Breakdown>();
	const websites = useFetchWrapper<WebsiteTotals[]>();

	const fetchAll = useCallback(() => {
		const body = JSON.stringify({
			...getFilterParamsForDashboard(filter),
			userName: subject.userName,
			hostName: subject.hostName,
		});
		summary.fireRequest({ body, requestType: "POST", url: "/api/visibility/summary", responseDataKey: "data[0]" });
		usage.fireRequest({ body, requestType: "POST", url: "/api/visibility/usage", responseDataKey: "data" });
		breakdown.fireRequest({ body, requestType: "POST", url: "/api/visibility/breakdown", responseDataKey: "data" });
		websites.fireRequest({ body, requestType: "POST", url: "/api/visibility/websites", responseDataKey: "data" });
		// fireRequest identities are stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter, subject.userName, subject.hostName]);

	useEffect(() => {
		if (filter.timeLimit.start && filter.timeLimit.end && pingStatus === "success") fetchAll();
	}, [filter, fetchAll, pingStatus]);

	const stats = summary.data;
	const chart = usage.data;
	const tops = breakdown.data;
	const sites = Array.isArray(websites.data) ? websites.data[0]?.domains ?? [] : [];
	const loading = pingStatus === "pending" || (!summary.isFetched && summary.isLoading);

	if (loading) return <IntermediateState type="loading" classNames="h-60" />;

	return (
		<div className="flex flex-col gap-4">
			<div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
				<StatTile href="/visibility/computers" heading={m.VISIBILITY_STAT_MACHINES} value={formatCompactNumber(stats?.machines || 0)} icon={Laptop} />
				<StatTile href="/visibility/people" heading={m.VISIBILITY_STAT_DEVELOPERS} value={formatCompactNumber(stats?.developers || 0)} icon={Users} />
				<StatTile href="/visibility/people" heading={m.VISIBILITY_STAT_RESPONSES} value={formatCompactNumber(stats?.responses || 0)} icon={Bot} />
				<StatTile href="/visibility/people" heading={m.VISIBILITY_STAT_OUTPUT_TOKENS} value={formatCompactNumber(stats?.output_tokens || 0)} icon={Coins} />
				<StatTile href="/visibility/people" heading={m.VISIBILITY_STAT_CACHE_TOKENS} value={formatCompactNumber(stats?.cache_read_tokens || 0)} icon={Database} />
				<StatTile href="/visibility/people" heading={m.VISIBILITY_STAT_LINES} value={formatCompactNumber(stats?.lines_added || 0)} icon={FileCode2} />
				<StatTile
					href="/visibility/people"
					heading={m.VISIBILITY_STAT_APP_HOURS}
					value={formatCompactNumber(Math.round(stats?.app_hours || 0))}
					icon={Clock}
				/>
			</div>

			<Card>
				<CardHeader className="pb-2">
					<CardTitle className="text-sm font-medium">{m.VISIBILITY_CHART_USAGE}</CardTitle>
				</CardHeader>
				<CardContent>
					<ResponsiveContainer width="100%" height={200}>
						{!chart || chart.series.length === 0 ? (
							<IntermediateState type="nodata" classNames="h-48" />
						) : (
							<BarChart data={chart.series} margin={{ top: 5, right: 20, left: 0, bottom: 5 }} className="cursor-pointer" onClick={narrowToBucket(chart.series.map((r) => String(r.bucket)))}>
								<CartesianGrid strokeDasharray="3 3" />
								<XAxis dataKey="bucket" className="text-xs stroke-stone-300" stroke="currentColor" />
								<YAxis className="text-xs stroke-stone-300" stroke="currentColor" allowDecimals={false} />
								<Tooltip labelClassName="dark:text-stone-700" />
								<Legend />
								{chart.tools.map((tool, index) => (
									<Bar
										key={tool}
										dataKey={tool}
										stackId="tools"
										fill={seriesColor(tool)}
										radius={index === chart.tools.length - 1 ? [4, 4, 0, 0] : undefined}
									/>
								))}
							</BarChart>
						)}
					</ResponsiveContainer>
				</CardContent>
			</Card>

			<div className="grid gap-4 lg:grid-cols-2">
				<TopTable
					title={m.VISIBILITY_TABLE_MODELS}
					columns={[
						{ header: m.VISIBILITY_COL_TOOL },
						{ header: m.VISIBILITY_COL_MODEL },
						{ header: m.VISIBILITY_COL_RESPONSES, align: "right" },
						{ header: m.VISIBILITY_COL_OUTPUT, align: "right" },
					]}
					rows={(tops?.models || []).map((r) => [r.tool, r.model || "—", r.responses, r.output_tokens])}
					empty={m.VISIBILITY_NO_DATA}
					onOpenRow={(row) =>
					setOpened({
						kind: "model",
						value: String(row[1]),
						tool: String(row[0]),
						title: m.VISIBILITY_TABLE_MODELS,
					})
					}
				/>
				<TopTable
					title={m.VISIBILITY_TABLE_PROJECTS}
					columns={[
						{ header: m.VISIBILITY_COL_PROJECT },
						{ header: m.VISIBILITY_COL_MACHINES, align: "right" },
						{ header: m.VISIBILITY_COL_RESPONSES, align: "right" },
						{ header: m.VISIBILITY_COL_OUTPUT, align: "right" },
					]}
					rows={(tops?.projects || []).map((r) => [r.project, r.machines, r.responses, r.output_tokens])}
					empty={m.VISIBILITY_NO_DATA}
					onOpenRow={(row) =>
					setOpened({
						kind: "project",
						value: String(row[0]),
						title: m.VISIBILITY_TABLE_PROJECTS,
					})
					}
				/>
				<TopTable
					title={m.VISIBILITY_TABLE_APPS}
					columns={[
						{ header: m.VISIBILITY_COL_APP },
						{ header: m.VISIBILITY_COL_MACHINES, align: "right" },
						{ header: m.VISIBILITY_COL_HOURS, align: "right" },
					]}
					rows={(tops?.apps || []).map((r) => [r.app_name, r.machines, Math.round(r.hours * 10) / 10])}
					empty={m.VISIBILITY_NO_DATA}
					onOpenRow={(row) =>
					setOpened({
						kind: "app",
						value: String(row[0]),
						title: m.VISIBILITY_TABLE_APPS,
					})
					}
				/>
				<TopTable
					title={m.VISIBILITY_TABLE_SERVICES}
					columns={[
						{ header: m.VISIBILITY_COL_SERVICE },
						{ header: m.VISIBILITY_COL_MACHINES, align: "right" },
						{ header: m.VISIBILITY_COL_HOURS, align: "right" },
					]}
					rows={(tops?.services || []).map((r) => [r.service, r.machines, Math.round(r.hours * 10) / 10])}
					empty={m.VISIBILITY_NO_DATA}
					onOpenRow={(row) =>
					setOpened({
						kind: "service",
						value: String(row[0]),
						title: m.VISIBILITY_TABLE_SERVICES,
					})
					}
				/>
				<TopTable
					title={m.VISIBILITY_TABLE_WEBSITES}
					note={m.VISIBILITY_WEB_TABLE_DOMAINS_NOTE}
					columns={[
						{ header: m.VISIBILITY_WEB_COL_SITE },
						{ header: m.VISIBILITY_WEB_COL_PEOPLE, align: "right" },
						{ header: m.VISIBILITY_WEB_COL_VISITS, align: "right" },
					]}
					rows={sites.slice(0, 10).map((d) => [d.domain, d.people, d.visits])}
					empty={m.VISIBILITY_NO_DATA}
				/>
			</div>

			{showWeek && <WeekGrid subject={subject} />}

			<DrilldownPanel
				target={opened}
				window={
					filter.timeLimit.start && filter.timeLimit.end
						? {
								start: new Date(filter.timeLimit.start).toISOString(),
								end: new Date(filter.timeLimit.end).toISOString(),
							}
						: null
				}
				subject={subject}
				onClose={() => setOpened(null)}
			/>
		</div>
	);
}
