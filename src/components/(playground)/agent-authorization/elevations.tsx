"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { ElevationView } from "@/lib/platform/agent-authorization/elevation";
import type { Person } from "@/lib/platform/agent-authorization/overview";
import { Chip, INPUT, MUTED, ROW, TABLE, TD, TH, THEAD, callAuthz, personName, when } from "./shared";

// SHIELD: agent authorization — elevation requests and their decisions. The
// buttons are offered to someone who may approve; the server refuses the
// requester, the agent's owner and the person it acts for whatever is shown.

function Decide({ elevation, onDone }: { elevation: ElevationView; onDone: () => void }) {
	const m = getMessage();
	const [mode, setMode] = useState<"idle" | "reject">("idle");
	const [reason, setReason] = useState("");
	const [hours, setHours] = useState(String(elevation.requestedHours));
	const [busy, setBusy] = useState(false);
	const send = async (body: Record<string, unknown>) => {
		setBusy(true);
		try {
			await callAuthz(`/api/agent-authorization/elevations/${elevation.id}`, { method: "POST", body: JSON.stringify(body) });
			toast.success(m.AGENT_AUTHZ_DECIDED);
			onDone();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	if (mode === "reject") {
		return (
			<div className="flex flex-col gap-1">
				<input className={INPUT} placeholder={m.AGENT_AUTHZ_REJECT_REASON} value={reason} onChange={(e) => setReason(e.target.value)} aria-label={m.AGENT_AUTHZ_REJECT_REASON} />
				<div className="flex gap-1">
					<Button size="sm" variant="destructive" disabled={busy} onClick={() => send({ decision: "reject", reason })}>
						{m.AGENT_AUTHZ_REJECT}
					</Button>
					<Button size="sm" variant="outline" onClick={() => setMode("idle")}>
						{m.AGENT_AUTHZ_CANCEL}
					</Button>
				</div>
			</div>
		);
	}
	return (
		<div className="flex items-center gap-1">
			<input className={`${INPUT} w-16`} type="number" min={1} value={hours} onChange={(e) => setHours(e.target.value)} aria-label={m.AGENT_AUTHZ_COL_HOURS} />
			<DemoReadOnly>
				<Button size="sm" disabled={busy} onClick={() => send({ decision: "approve", hours: Number(hours) })}>
					{m.AGENT_AUTHZ_APPROVE}
				</Button>
			</DemoReadOnly>
			<DemoReadOnly>
				<Button size="sm" variant="outline" disabled={busy} onClick={() => setMode("reject")}>
					{m.AGENT_AUTHZ_REJECT}
				</Button>
			</DemoReadOnly>
		</div>
	);
}

export default function Elevations({
	elevations,
	people,
	canApprove,
	showAgent,
	onChanged,
}: {
	elevations: ElevationView[];
	people: Record<string, Person>;
	canApprove: boolean;
	showAgent?: boolean;
	onChanged: () => void;
}) {
	const m = getMessage();
	if (!elevations.length) return <p className={MUTED}>{m.AGENT_AUTHZ_ELEVATIONS_EMPTY}</p>;
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className={TABLE}>
				<thead className={THEAD}>
					<tr>
						<th className={TH}>{m.AGENT_AUTHZ_COL_REQUESTED}</th>
						{showAgent && <th className={TH}>{m.AGENT_AUTHZ_COL_AGENT}</th>}
						<th className={TH}>{m.AGENT_AUTHZ_COL_TARGET}</th>
						<th className={TH}>{m.AGENT_AUTHZ_COL_HOURS}</th>
						<th className={TH}>{m.AGENT_AUTHZ_COL_JUSTIFICATION}</th>
						<th className={TH}>{m.AGENT_AUTHZ_COL_REQUESTER}</th>
						<th className={TH}>{m.AGENT_AUTHZ_COL_STATUS}</th>
					</tr>
				</thead>
				<tbody>
					{elevations.map((e) => (
						<tr key={e.id} className={ROW}>
							<td className={`${TD} whitespace-nowrap`}>{when(e.createdAt)}</td>
							{showAgent && <td className={TD}>{e.agentName}</td>}
							<td className={TD}>
								<span className="font-mono">{e.target}</span>
								<div className={MUTED}>
									{m.AGENT_AUTHZ_DIMENSION_LABELS[e.dimension] ?? e.dimension}
									{e.action ? ` · ${m.AGENT_AUTHZ_ACTION_LABELS[e.action] ?? e.action}` : ""}
								</div>
							</td>
							<td className={TD}>{m.AGENT_AUTHZ_HOURS(e.requestedHours)}</td>
							<td className={`${TD} max-w-xs`}>{e.justification}</td>
							<td className={TD}>
								{personName(people, e.requesterUserId)}
								{e.onBehalfOfAssertedUserId && <div className={MUTED}>{m.AGENT_AUTHZ_ON_BEHALF_ASSERTED(personName(people, e.onBehalfOfAssertedUserId))}</div>}
							</td>
							<td className={TD}>
								{e.status === "submitted" && canApprove ? (
									<Decide elevation={e} onDone={onChanged} />
								) : (
									<div className="flex flex-col gap-1">
										<Chip tone={e.status === "approved" ? "ok" : e.status === "submitted" ? "warn" : "neutral"}>{m.AGENT_AUTHZ_ELEVATION_STATUS_LABELS[e.status] ?? e.status}</Chip>
										{e.status === "approved" && e.grantExpiresAt && <span className={MUTED}>{m.AGENT_AUTHZ_APPROVED_UNTIL(when(e.grantExpiresAt))}</span>}
										{e.reviewerUserId && <span className={MUTED}>{personName(people, e.reviewerUserId)}</span>}
										{e.rejectionReason && <span className={MUTED}>{e.rejectionReason}</span>}
									</div>
								)}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
