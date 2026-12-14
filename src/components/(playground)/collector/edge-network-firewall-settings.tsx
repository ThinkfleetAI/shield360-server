"use client";

/**
 * SHIELD: Edge network firewall on WAF & RASP → Edge instances. What each Edge
 * instance reports about its stateful packet firewall: its state (on trial,
 * enforcing, rolled back), mode, rules in force, hits and issues in plain
 * sentences.
 *
 * SHIELD: Edge firewall rules — the rules are rows of Security → Rules now
 * (Edge firewall rules) and the address groups are its IP sets (Protection
 * settings → Edge firewall). This card is read only: the rules Edge gets and
 * the IP sets, each instance's report, and a banner leading to Rules.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Network } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import MovedBanner from "@/components/(playground)/security/rules/moved-banner";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { hitsByRule, type NetworkFirewallSettings, type NfwDirection, type NfwRule, type ReportedNetworkFirewall } from "@/lib/platform/edge/network-firewall";
import { EDGE_FIREWALL_RULES_HREF } from "@/lib/security/rules/view";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const CELL = "px-2 py-1.5 align-top";

type Instance = { id: string; name: string; status: string; version: string; networkFirewall: ReportedNetworkFirewall | null };
type View = { settings: NetworkFirewallSettings; instances: Instance[]; movedAt?: string | null };

/** What each Edge instance's packet firewall reports. */
export function NetworkFirewallReported({ instances }: { instances: Instance[] }) {
	const m = getMessage();
	const on = instances.filter((i) => i.networkFirewall);
	if (!instances.length) return <p className={MUTED}>{m.NFW_NO_INSTANCES}</p>;
	if (!on.length) return <p className={MUTED}>{m.NFW_NONE_REPORTED}</p>;
	return (
		<ul className="space-y-2">
			{on.map((i) => {
				const nf = i.networkFirewall as ReportedNetworkFirewall;
				const good = nf.state === "confirmed" || nf.state === "trial";
				return (
					<li key={i.id} className="space-y-1 rounded-md border border-stone-200 p-3 dark:border-stone-800">
						<p className="flex flex-wrap items-center gap-2 text-sm font-medium">
							{i.name}
							<Badge variant="outline" className={good ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}>
								{m.NFW_STATE[nf.state] ?? nf.state}
							</Badge>
							{i.status !== "active" ? <span className={MUTED}>{m.NFW_STALE}</span> : null}
						</p>
						<p className={MUTED}>{m.NFW_INSTANCE_SUMMARY({ mode: nf.mode, inbound: nf.inbound.length, outbound: nf.outbound.length, defaultInbound: nf.defaultInbound, defaultOutbound: nf.defaultOutbound, blocked: nf.blocked, quarantined: nf.quarantined })}</p>
						{nf.issues.map((issue) => (
							<p key={issue} role="alert" className="text-sm text-amber-700 dark:text-amber-400">
								{issue}
							</p>
						))}
					</li>
				);
			})}
		</ul>
	);
}

const portsOf = (r: NfwRule) => (r.fromPort === null ? (r.icmpType === null ? "" : String(r.icmpType)) : r.fromPort === r.toPort ? String(r.fromPort) : `${r.fromPort}-${r.toPort}`);

export default function EdgeNetworkFirewallSettings({ reloadKey }: { reloadKey: string }) {
	const m = getMessage();
	const [dir, setDir] = useState<NfwDirection>("inbound");
	const { data, error, isLoading, fireRequest } = useFetchWrapper<View>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: "/api/edge/network-firewall" }), [fireRequest]);

	useEffect(() => {
		load();
	}, [load, reloadKey]);

	const hits = useMemo(() => hitsByRule(data?.instances ?? []), [data]);
	const rules = data?.settings.rules ?? [];
	const shown = rules.filter((r) => r.direction === dir).sort((a, b) => a.priority - b.priority);

	return (
		<Card className="w-full max-w-5xl">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Network className="size-4" />
					{m.NFW_TITLE}
				</CardTitle>
				<p className="text-sm font-normal text-stone-500 dark:text-stone-400">{m.NFW_DESCRIPTION}</p>
			</CardHeader>
			<CardContent className="space-y-4">
				<MovedBanner text={m.SR_MOVED_BANNER_NETWORK} href={EDGE_FIREWALL_RULES_HREF} linkText={m.SR_MOVED_OPEN_RULES} />
				{isLoading && !data ? (
					<div className="h-16 animate-pulse bg-stone-100 dark:bg-stone-900" />
				) : error && !data ? (
					<div className="flex items-center justify-between gap-4">
						<p className="text-sm text-red-600 dark:text-red-400">{m.NFW_LOAD_FAILED}</p>
						<Button size="sm" variant="outline" onClick={load}>
							{m.EDGE_RETRY}
						</Button>
					</div>
				) : data ? (
					<>
						{data.movedAt ? <p className={MUTED}>{m.SR_EDGE_FIREWALL_MOVED(new Date(data.movedAt).toLocaleString())}</p> : null}
						<section className="space-y-2" aria-label={m.NFW_REPORTED_TITLE}>
							<h4 className="text-sm font-medium">{m.NFW_REPORTED_TITLE}</h4>
							<NetworkFirewallReported instances={data.instances} />
						</section>
						<section className="space-y-2" aria-label={m.NFW_RULES_LABEL(dir)}>
							<div className="flex gap-1" role="tablist">
								{(["inbound", "outbound"] as const).map((d) => (
									<Button key={d} size="sm" role="tab" aria-selected={dir === d} variant={dir === d ? "secondary" : "ghost"} onClick={() => setDir(d)}>
										{d === "inbound" ? m.NFW_INBOUND : m.NFW_OUTBOUND} ({rules.filter((r) => r.direction === d).length})
									</Button>
								))}
							</div>
							{!shown.length ? (
								<p className={MUTED}>{m.NFW_EMPTY(dir)}</p>
							) : (
								<div className="overflow-x-auto">
									<table className="w-full text-left text-sm">
										<thead className={MUTED}>
											<tr>
												<th className={CELL}>{m.NFW_COL_PRIORITY}</th>
												<th className={CELL}>{m.NFW_COL_ACTION}</th>
												<th className={CELL}>{m.NFW_COL_PROTOCOL}</th>
												<th className={CELL}>{m.NFW_COL_PORTS}</th>
												<th className={CELL}>{dir === "outbound" ? m.NFW_COL_DESTINATION : m.NFW_COL_SOURCE}</th>
												<th className={CELL}>{m.NFW_COL_DESCRIPTION}</th>
												<th className={`${CELL} text-right`}>{m.NFW_COL_HITS}</th>
											</tr>
										</thead>
										<tbody>
											{shown.map((r) => (
												<tr key={r.id} className="border-t border-stone-200 dark:border-stone-800">
													<td className={`${CELL} font-mono text-xs`}>{r.priority}</td>
													<td className={CELL}>{m.NFW_ACTIONS[r.action]}</td>
													<td className={CELL}>{m.NFW_PROTOCOLS[r.protocol]}</td>
													<td className={`${CELL} font-mono text-xs`}>{portsOf(r) || m.NFW_ALL_PORTS}</td>
													<td className={`${CELL} font-mono text-xs`}>{[...r.cidrs, ...r.groups].join(" ") || m.NFW_ANYWHERE}</td>
													<td className={`${CELL} text-xs`}>{r.description}</td>
													<td className={`${CELL} text-right font-mono text-xs`}>{hits[r.id] === undefined ? "—" : m.NFW_HITS(hits[r.id])}</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							)}
						</section>
						<section className="space-y-2" aria-label={m.SR_IP_SETS_TITLE}>
							<h4 className="text-sm font-medium">{m.SR_IP_SETS_TITLE}</h4>
							{data.settings.groups.length ? (
								<ul className="space-y-1">
									{data.settings.groups.map((g) => (
										<li key={g.name} className="text-xs">
											<span className="font-mono font-medium">{g.name}</span> <span className={`${MUTED} font-mono`}>{g.addresses.join(" ")}</span>
										</li>
									))}
								</ul>
							) : (
								<p className={MUTED}>{m.SR_IP_SETS_EMPTY}</p>
							)}
						</section>
					</>
				) : null}
			</CardContent>
		</Card>
	);
}
