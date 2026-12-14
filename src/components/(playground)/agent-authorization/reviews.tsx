"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { AccessFinding } from "@/lib/platform/agent-gateway/least-privilege";
import type { Person } from "@/lib/platform/agent-authorization/overview";
import type { ReviewView } from "@/lib/platform/agent-authorization/review";
import { Chip, INPUT, MUTED, ROW, SECTION_CLASSES, TABLE, TD, TH, THEAD, callAuthz, day, personName, when } from "./shared";

// SHIELD: agent authorization — access reviews: the unused access suggested
// for removal (least privilege, grant against use), the owner's or a
// reviewer's attestation, and the history. Offered to the owner and to
// reviewers; the server decides who may.

export default function Reviews({
	agentId,
	reviews,
	suggestions,
	people,
	canReview,
	enrolled,
	dueAt,
	overdue,
	onChanged,
}: {
	agentId: string;
	reviews: ReviewView[];
	suggestions: AccessFinding[];
	people: Record<string, Person>;
	canReview: boolean;
	enrolled: boolean;
	dueAt: string | null;
	overdue: boolean;
	onChanged: () => void;
}) {
	const m = getMessage();
	const [remove, setRemove] = useState<string[]>([]);
	const [notes, setNotes] = useState("");
	const [busy, setBusy] = useState(false);
	const removable = suggestions.filter((s) => s.grantId);

	const attest = async () => {
		setBusy(true);
		try {
			await callAuthz(`/api/agent-authorization/agents/${agentId}/reviews`, { method: "POST", body: JSON.stringify({ removeGrantIds: remove, notes }) });
			toast.success(m.AGENT_AUTHZ_REVIEW_DONE);
			setRemove([]);
			setNotes("");
			onChanged();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col gap-4">
			{dueAt && (
				<p className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-200">
					{m.AGENT_AUTHZ_REVIEW_DUE(day(dueAt))} {overdue && <Chip tone="warn">{m.AGENT_AUTHZ_STATUS_OVERDUE}</Chip>}
				</p>
			)}
			{enrolled && canReview && (
				<section className={SECTION_CLASSES}>
					<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AGENT_AUTHZ_REVIEW_SUGGESTIONS}</h3>
					{!suggestions.length && <p className={MUTED}>{m.AGENT_AUTHZ_REVIEW_NO_SUGGESTIONS}</p>}
					{suggestions.map((s, i) => (
						<div key={`${s.grantId ?? "agent"}:${i}`} className="flex items-start gap-2 text-xs text-stone-800 dark:text-stone-100">
							{s.grantId && (
								<Checkbox
									aria-label={m.AGENT_AUTHZ_REVIEW_REMOVE}
									checked={remove.includes(s.grantId)}
									onCheckedChange={(on) => setRemove(on ? [...remove, s.grantId!] : remove.filter((g) => g !== s.grantId))}
								/>
							)}
							<div>
								<Chip tone="warn">{m.AGENT_AUTHZ_ISSUE_LABELS[s.issue] ?? s.issue}</Chip> {s.resourceName}
								{s.tools?.length ? <div className="font-mono">{s.tools.join(", ")}</div> : null}
							</div>
						</div>
					))}
					{removable.length > 0 && <p className={MUTED}>{m.AGENT_AUTHZ_REVIEW_REMOVE}</p>}
					<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
						{m.AGENT_AUTHZ_REVIEW_NOTES}
						<input className={INPUT} value={notes} onChange={(e) => setNotes(e.target.value)} />
					</label>
					<p className={MUTED}>{m.AGENT_AUTHZ_REVIEW_ATTEST_HINT}</p>
					<div>
						<DemoReadOnly>
							<Button size="sm" disabled={busy} onClick={attest}>
								{m.AGENT_AUTHZ_REVIEW_ATTEST}
							</Button>
						</DemoReadOnly>
					</div>
				</section>
			)}
			{!reviews.length ? (
				<p className={MUTED}>{m.AGENT_AUTHZ_REVIEWS_EMPTY}</p>
			) : (
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
					<table className={TABLE}>
						<thead className={THEAD}>
							<tr>
								<th className={TH}>{m.AGENT_AUTHZ_COL_WHEN}</th>
								<th className={TH}>{m.AGENT_AUTHZ_COL_OWNER}</th>
								<th className={TH}>{m.AGENT_AUTHZ_COL_OUTCOME}</th>
								<th className={TH}>{m.AGENT_AUTHZ_COL_POLICY}</th>
							</tr>
						</thead>
						<tbody>
							{reviews.map((r) => (
								<tr key={r.id} className={ROW}>
									<td className={`${TD} whitespace-nowrap`}>{when(r.createdAt)}</td>
									<td className={TD}>{personName(people, r.reviewerUserId)}</td>
									<td className={TD}>
										<Chip tone={r.outcome === "attested" ? "ok" : "warn"}>{m.AGENT_AUTHZ_REVIEW_OUTCOME_LABELS[r.outcome] ?? r.outcome}</Chip>
										{r.removedGrants > 0 && <div className={MUTED}>{m.AGENT_AUTHZ_REVIEW_REMOVED(r.removedGrants)}</div>}
										{r.notes && <div className={MUTED}>{r.notes}</div>}
									</td>
									<td className={`${TD} font-mono`}>{r.policyVersion}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}
