"use client";

import ChartFrame from "@/components/charts/chart-frame";
import { useAlertsData } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import type { WaFilter } from "@/lib/platform/web-analytics/filters";
import { waQuery, type WaAcquisition, type WaAudience, type WaCampaign, type WaCount, type WaRange } from "@/lib/platform/web-analytics/shared";
import { BarList, CountTable, formatCount, LoadState, onKey, ROW, TD, TH, THEAD, useCaption } from "./parts";

// SHIELD: web analytics — the Acquisition tab (referrer origins and UTM
// campaigns of page loads) and the Audience tab (countries, devices,
// browsers). Every chart says what it counts, over which window, for which
// scope, and every bar and table row opens the Visitors list filtered to it.

/** The UTM filter a campaign row drills to: all three fields, the empty ones matching "(no …)". */
const campaignFilter = (c: WaCampaign): WaFilter => ({ utm_source: c.source, utm_medium: c.medium, utm_campaign: c.campaign });

export function WaAcquisitionTab({ range, onOpenVisitors }: { range: WaRange; onOpenVisitors: (filter: WaFilter) => void }) {
	const m = getMessage();
	const { period, scope } = useCaption(range);
	const [load, reload] = useAlertsData<WaAcquisition>(`/api/telemetry/web-analytics/acquisition?${waQuery(range)}`);
	if (load.state !== "ready") return <LoadState load={load} onRetry={reload} />;
	const referrer = (name: string) => name || m.WA_REFERRER_DIRECT;
	const openReferrer = (r: WaCount) => onOpenVisitors({ referrer: r.name });
	// Bars are keyed by row index so two campaigns with the same label stay apart.
	const campaigns: WaCount[] = load.data.campaigns.map((c, i) => ({ name: String(i), sessions: c.sessions, views: c.views }));
	const campaignLabel = (key: string) => {
		const c = load.data.campaigns[Number(key)];
		return c ? m.WA_CAMPAIGN_LABEL(c.source, c.medium, c.campaign) : key;
	};
	const openCampaign = (c: WaCampaign | undefined) => c && onOpenVisitors(campaignFilter(c));
	return (
		<div className="grid gap-6 lg:grid-cols-2">
			<ChartFrame
				title={m.WA_REFERRERS_TITLE}
				measure={m.WA_MEASURE_LANDINGS}
				period={period}
				scope={scope}
				state={load.data.referrers.length ? "ready" : "empty"}
				empty={m.WA_REFERRERS_EMPTY}
				table={<CountTable rows={load.data.referrers} nameLabel={m.WA_COL_REFERRER} label={referrer} onOpen={openReferrer} />}
			>
				<BarList rows={load.data.referrers} label={referrer} value={(r) => r.sessions} onOpen={openReferrer} />
			</ChartFrame>
			<ChartFrame
				title={m.WA_CAMPAIGNS_TITLE}
				measure={m.WA_MEASURE_LANDINGS}
				period={period}
				scope={scope}
				state={campaigns.length ? "ready" : "empty"}
				empty={m.WA_CAMPAIGNS_EMPTY}
				table={
					<table className="w-full text-left text-xs">
						<thead className={THEAD}>
							<tr>
								<th className={TH}>{m.WA_COL_SOURCE}</th>
								<th className={TH}>{m.WA_COL_MEDIUM}</th>
								<th className={TH}>{m.WA_COL_CAMPAIGN}</th>
								<th className={TH}>{m.WA_COL_SESSIONS}</th>
								<th className={TH}>{m.WA_COL_VIEWS}</th>
							</tr>
						</thead>
						<tbody>
							{load.data.campaigns.map((c) => (
								<tr key={`${c.source}|${c.medium}|${c.campaign}`} tabIndex={0} className={ROW} onClick={() => openCampaign(c)} onKeyDown={onKey(() => openCampaign(c))}>
									<td className={TD}>{c.source || m.WA_NONE}</td>
									<td className={TD}>{c.medium || m.WA_NONE}</td>
									<td className={TD}>{c.campaign || m.WA_NONE}</td>
									<td className={TD}>{formatCount(c.sessions)}</td>
									<td className={TD}>{formatCount(c.views)}</td>
								</tr>
							))}
						</tbody>
					</table>
				}
			>
				<BarList rows={campaigns} label={campaignLabel} value={(r) => r.sessions} onOpen={(r) => openCampaign(load.data.campaigns[Number(r.name)])} />
			</ChartFrame>
		</div>
	);
}

export function WaAudienceTab({ range, onOpenVisitors }: { range: WaRange; onOpenVisitors: (filter: WaFilter) => void }) {
	const m = getMessage();
	const { period, scope } = useCaption(range);
	const [load, reload] = useAlertsData<WaAudience>(`/api/telemetry/web-analytics/audience?${waQuery(range)}`);
	if (load.state !== "ready") return <LoadState load={load} onRetry={reload} />;
	const parts: { key: "countries" | "devices" | "browsers"; filter: "country" | "device" | "browser"; title: string; col: string; label: (n: string) => string; empty: string }[] = [
		{ key: "countries", filter: "country", title: m.WA_COUNTRIES_TITLE, col: m.WA_COL_COUNTRY, label: (n) => n || m.WA_COUNTRY_UNKNOWN, empty: m.WA_COUNTRIES_EMPTY },
		{ key: "devices", filter: "device", title: m.WA_DEVICES_TITLE, col: m.WA_COL_DEVICE, label: (n) => m.WA_DEVICE_LABELS[n] ?? n, empty: m.WA_AUDIENCE_EMPTY },
		{ key: "browsers", filter: "browser", title: m.WA_BROWSERS_TITLE, col: m.WA_COL_BROWSER, label: (n) => m.WA_BROWSER_LABELS[n] ?? n, empty: m.WA_AUDIENCE_EMPTY },
	];
	return (
		<div className="grid gap-6 lg:grid-cols-3">
			{parts.map((p) => {
				const rows = load.data[p.key];
				const open = (r: WaCount) => onOpenVisitors({ [p.filter]: r.name });
				return (
					<ChartFrame
						key={p.key}
						title={p.title}
						measure={m.WA_MEASURE_SESSIONS}
						period={period}
						scope={scope}
						state={rows.length ? "ready" : "empty"}
						empty={p.empty}
						table={<CountTable rows={rows} nameLabel={p.col} label={p.label} onOpen={open} />}
					>
						<BarList rows={rows} label={p.label} value={(r) => r.sessions} onOpen={open} />
					</ChartFrame>
				);
			})}
		</div>
	);
}
