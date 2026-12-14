"use client";

/**
 * The web as the collectors saw it: hours on AI services, and the sites people
 * opened. The two are measured differently and shown apart — see
 * lib/platform/collector/websites.ts.
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Clock, Globe, MousePointerClick } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { StatTile, TopTable } from "@/components/(playground)/collector/parts";
import DrilldownPanel, { type DrilldownTarget } from "@/components/(playground)/collector/drilldown-panel";
import type { Subject } from "@/components/(playground)/collector/subject-filter";
import { personHref } from "@/lib/visibility/subject-links";
import { formatCompactNumber } from "@/components/(playground)/manage-dashboard/board-creator/utils/formatters";
import { seriesColor } from "@/lib/ui/series-colors";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { formatDateTime } from "@/utils/date";

type Websites = {
	totals: { serviceHours: number; visits: number; domains: number };
	services: { service: string; hours: number; machines: number; people: number }[];
	domains: { domain: string; visits: number; machines: number; people: number; lastVisit: string | null }[];
	browsers: { browser: string; visits: number }[];
	people: { userName: string; serviceHours: number; visits: number; domains: number }[];
	browsingCollected: boolean;
};

const hours = (value: number) => Math.round(value * 10) / 10;

// ClickHouse returns "YYYY-MM-DD hh:mm:ss" in UTC; shown in the reader's zone.
const when = (value: string | null) => formatDateTime(value, undefined, "—");

export default function CollectorWebsites({
	subject,
	onSubject,
}: {
	subject: Subject;
	onSubject: (next: Subject) => void;
}) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const websites = useFetchWrapper<Websites[]>();
	const [opened, setOpened] = useState<DrilldownTarget | null>(null);
	const router = useRouter();

	useEffect(() => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		websites.fireRequest({
			body: JSON.stringify({
				...getFilterParamsForDashboard(filter),
				userName: subject.userName,
				hostName: subject.hostName,
			}),
			requestType: "POST",
			url: "/api/visibility/websites",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter, pingStatus, subject.userName, subject.hostName]);

	const data = Array.isArray(websites.data) ? websites.data[0] : undefined;
	if (pingStatus === "pending" || (!websites.isFetched && websites.isLoading)) {
		return <IntermediateState type="loading" classNames="h-60" />;
	}

	const services = data?.services ?? [];

	return (
		<div className="flex flex-col gap-4">
			<div className="grid gap-4 md:grid-cols-3">
				<StatTile href="#websites-services" heading={m.VISIBILITY_WEB_SERVICE_HOURS} value={String(hours(data?.totals.serviceHours || 0))} icon={Clock} />
				<StatTile href="#websites-services" heading={m.VISIBILITY_WEB_DOMAINS} value={formatCompactNumber(data?.totals.domains || 0)} icon={Globe} />
				<StatTile href="#websites-services" heading={m.VISIBILITY_WEB_VISITS} value={formatCompactNumber(data?.totals.visits || 0)} icon={MousePointerClick} />
			</div>

			{data && !data.browsingCollected && (
				<p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
					{m.VISIBILITY_WEB_BROWSING_OFF}
				</p>
			)}

			<div id="websites-services" />
			<Card>
				<CardHeader className="pb-2">
					<CardTitle className="text-sm font-medium">{m.VISIBILITY_WEB_TABLE_SERVICES}</CardTitle>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.VISIBILITY_WEB_TABLE_SERVICES_NOTE}</p>
				</CardHeader>
				<CardContent>
					{services.length === 0 ? (
						<IntermediateState type="nodata" classNames="h-40" />
					) : (
						<ResponsiveContainer width="100%" height={Math.max(160, services.length * 32)}>
							<BarChart
								data={services.map((s) => ({ ...s, hours: hours(s.hours) }))}
								layout="vertical"
								margin={{ top: 5, right: 20, left: 20, bottom: 5 }}
							>
								<CartesianGrid strokeDasharray="3 3" horizontal={false} />
								<XAxis type="number" className="text-xs stroke-stone-300" stroke="currentColor" unit=" h" />
								<YAxis
									type="category"
									dataKey="service"
									width={140}
									className="text-xs stroke-stone-300"
									stroke="currentColor"
								/>
								<Tooltip labelClassName="dark:text-stone-700" formatter={(value) => [`${value} h`, m.VISIBILITY_COL_HOURS]} />
								<Bar
									dataKey="hours"
									radius={[0, 4, 4, 0]}
									cursor="pointer"
									onClick={(entry: { service?: string; payload?: { service?: string } }) => {
										const service = entry?.payload?.service ?? entry?.service;
										if (service) setOpened({ kind: "service", value: service, title: m.VISIBILITY_WEB_TABLE_SERVICES });
									}}
								>
									{/* One colour per service, the same on every page. */}
									{services.map((s) => (
										<Cell key={s.service} fill={seriesColor(s.service)} />
									))}
								</Bar>
							</BarChart>
						</ResponsiveContainer>
					)}
				</CardContent>
			</Card>

			<div className="grid gap-4 lg:grid-cols-2">
				<TopTable
					title={m.VISIBILITY_WEB_TABLE_DOMAINS}
					note={m.VISIBILITY_WEB_TABLE_DOMAINS_NOTE}
					columns={[
						{ header: m.VISIBILITY_WEB_COL_SITE },
						{ header: m.VISIBILITY_WEB_COL_PEOPLE, align: "right" },
						{ header: m.VISIBILITY_WEB_COL_VISITS, align: "right" },
						{ header: m.VISIBILITY_WEB_COL_LAST, align: "right" },
					]}
					rows={(data?.domains ?? []).map((d) => [d.domain, d.people, d.visits, when(d.lastVisit)])}
					empty={m.VISIBILITY_NO_DATA}
				/>
				<div className="flex flex-col gap-4">
					{!subject.userName && (
						<TopTable
							title={m.VISIBILITY_WEB_TABLE_PEOPLE}
							columns={[
								{ header: m.VISIBILITY_WEB_COL_PERSON },
								{ header: m.VISIBILITY_WEB_COL_AI_HOURS, align: "right" },
								{ header: m.VISIBILITY_WEB_COL_SITES, align: "right" },
								{ header: m.VISIBILITY_WEB_COL_VISITS, align: "right" },
							]}
							rows={(data?.people ?? []).map((p) => [p.userName, hours(p.serviceHours), p.domains, p.visits])}
							empty={m.VISIBILITY_NO_DATA}
							// Opening a person goes to their page.
							onOpenRow={(row) => router.push(personHref(String(row[0])))}
						/>
					)}
					<TopTable
						title={m.VISIBILITY_WEB_TABLE_BROWSERS}
						columns={[
							{ header: m.VISIBILITY_WEB_COL_BROWSER },
							{ header: m.VISIBILITY_WEB_COL_VISITS, align: "right" },
						]}
						rows={(data?.browsers ?? []).map((b) => [b.browser, b.visits])}
						empty={m.VISIBILITY_NO_DATA}
					/>
				</div>
			</div>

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
