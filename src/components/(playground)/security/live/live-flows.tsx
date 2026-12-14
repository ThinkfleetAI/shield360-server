"use client";

/**
 * SHIELD: network flows — the detail panel's part for an Edge instance: its
 * sampled intrusion detection and DNS records, merged: which inside address
 * talked to which outside name or address, by protocol, with counts over the
 * window. Each row opens the matching events (Edge's events page, narrowed to
 * the family, the instance, the name or outside network and, for viewers who
 * may see addresses, the inside address). Addresses arrive masked from the
 * server for everyone else (lib/security/live/flows.ts).
 */

import Link from "next/link";
import { Note, SubHeading } from "@/components/(playground)/command-center/frame/parts";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import getMessage from "@/constants/messages";
import { wafWindowHref } from "@/lib/security/drill/record-links";
import type { DetailFlowRow, DetailFlows, FlowSource } from "@/lib/security/live/flows";

/** The events page for one flow row and one of its sources, over the detail's window. Pure; pass it through useWorkspaceHref. */
export function flowEventsHref(row: DetailFlowRow, source: FlowSource, instance: string | undefined, span: { from: number; to: number }): string {
	return wafWindowHref(span, { source: "waf", category: source, ...(instance ? { instance } : {}), ...row.drill });
}

export default function LiveFlows({ flows, instance, span }: { flows: DetailFlows; instance?: string; span: { from: number; to: number } }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	return (
		<div className="flex flex-col gap-2" data-testid="live-flows">
			<SubHeading>{m.SLV_D_FLOWS}</SubHeading>
			{flows.state === "failed" ? (
				<Note>{m.SLV_D_FAILED}</Note>
			) : flows.rows.length ? (
				<>
					<p className="text-xs text-secondary">{m.SLV_D_FLOWS_SUMMARY(flows.records, flows.rows.length)}</p>
					<div className="overflow-x-auto">
						<table className="w-full text-xs">
							<thead>
								<tr className="text-left text-tertiary">
									<th className="py-1 font-medium">{m.SLV_D_FLOWS_COLUMNS.inside}</th>
									<th className="py-1 font-medium">{m.SLV_D_FLOWS_COLUMNS.outside}</th>
									<th className="py-1 font-medium">{m.SLV_D_FLOWS_COLUMNS.protocol}</th>
									<th className="py-1 text-right font-medium">{m.SLV_D_FLOWS_COLUMNS.records}</th>
								</tr>
							</thead>
							<tbody>
								{flows.rows.map((r) => (
									<tr key={`${r.inside}\u0001${r.outside}\u0001${r.protocol}`} className="border-t border-secondary align-top">
										<td className="py-1 font-mono break-all">{r.inside || "—"}</td>
										<td className="py-1 font-mono break-all">
											{r.sources.map((source, i) => {
												const href = inWorkspace(flowEventsHref(r, source, instance, span));
												const label = i === 0 ? r.outside : m.SLV_D_FLOWS_SOURCE_LABELS[source];
												return href ? (
													<Link key={source} href={href} title={m.SLV_D_FLOWS_OPEN(r.inside, r.outside)} className={i === 0 ? "text-brand-secondary hover:underline" : "ml-2 font-sans text-quaternary hover:underline"}>
														{label}
													</Link>
												) : (
													<span key={source}>{i === 0 ? label : null}</span>
												);
											})}
										</td>
										<td className="py-1">{r.protocol || "—"}</td>
										<td className="py-1 text-right tabular-nums">{r.flows.toLocaleString("en-US")}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</>
			) : (
				<Note>{m.SLV_D_FLOWS_EMPTY}</Note>
			)}
		</div>
	);
}
