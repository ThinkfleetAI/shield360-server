"use client";

// SHIELD: transports — one transport: what it carries (each item's diff, from
// the target's state before to the state it releases), its impact on the
// target (who uses each artifact, the cost of a model change, the latest
// evaluation), the steps the caller may take, the release log and the
// timeline. Every step is checked again on the server.

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ArrowRight, Loader2, Lock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import { DiffTable } from "@/components/(playground)/compliance/change-control/parts";
import { ArtifactTypeBadge, StepError, TransportStatusBadge, formatMoney, formatPerCall } from "@/components/(playground)/compliance/transports/parts";
import getMessage from "@/constants/messages";
import { diffValues } from "@/lib/platform/change-control/diff";
import type { ItemImpact, TransportImpact } from "@/lib/platform/governance/transports/impact";
import { lineDiff, listChanges, readablePrompt } from "@/lib/platform/governance/transports/text-diff";
import {
	TRANSPORT_LIMITS,
	type ApprovedModelsSnapshot,
	type EnforcementSnapshot,
	type PromptSnapshot,
	type TransportAction,
	type TransportDetail as Detail,
	type TransportItem,
} from "@/lib/platform/governance/transports/types";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type DetailData = { transport: Detail; nextActions: TransportAction[]; names: Record<string, string>; canManage: boolean; own: boolean; auditor: boolean };

const when = (value: string | null) => (value ? formatDateTime(value) : "");

function PromptDiff({ item }: { item: TransportItem }) {
	const m = getMessage();
	const before = item.before as PromptSnapshot;
	const after = item.after as PromptSnapshot;
	const { lines, truncated } = lineDiff(readablePrompt(before.text || ""), readablePrompt(after.text || ""));
	const changed = lines.some((l) => l.kind !== "same");
	return (
		<div className="flex flex-col gap-1">
			{!changed ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.TRANSPORT_UI_TEXT_UNCHANGED}</p> : null}
			<pre className="max-h-80 overflow-auto rounded-md border border-stone-200 bg-stone-50 p-2 font-mono text-xs leading-5 dark:border-stone-800 dark:bg-stone-950" data-testid="transport-prompt-diff">
				{lines.map((l, i) => (
					<div
						key={i}
						className={
							l.kind === "added"
								? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
								: l.kind === "removed"
									? "bg-red-50 text-red-700 line-through dark:bg-red-950/50 dark:text-red-400"
									: "text-stone-700 dark:text-stone-300"
						}
					>
						{l.kind === "added" ? "+ " : l.kind === "removed" ? "- " : "  "}
						{l.text || " "}
					</div>
				))}
			</pre>
			{truncated ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.TRANSPORT_UI_DIFF_TRUNCATED(TRANSPORT_LIMITS.diffLines)}</p> : null}
		</div>
	);
}

function ModelsDiff({ item }: { item: TransportItem }) {
	const m = getMessage();
	const before = item.before as ApprovedModelsSnapshot;
	const after = item.after as ApprovedModelsSnapshot;
	const providers = listChanges(before.providers, after.providers);
	const models = listChanges(before.models, after.models);
	const rows: [string, string[], string[]][] = [
		[m.TRANSPORT_UI_PROVIDERS, providers.removed, providers.added],
		[m.TRANSPORT_UI_MODELS, models.removed, models.added],
	];
	return (
		<div className="flex flex-col gap-1 text-xs" data-testid="transport-models-diff">
			{!!before.enabled !== !!after.enabled ? (
				<p className="text-stone-700 dark:text-stone-300">{after.enabled ? m.TRANSPORT_UI_LIST_TURNED_ON : m.TRANSPORT_UI_LIST_TURNED_OFF}</p>
			) : null}
			{rows.map(([label, removed, added]) =>
				removed.length || added.length ? (
					<div key={label} className="flex flex-wrap items-center gap-1.5">
						<span className="w-20 text-stone-500 dark:text-stone-400">{label}</span>
						{removed.map((v) => (
							<span key={`-${v}`} className="rounded-sm bg-red-50 px-1.5 py-0.5 font-mono text-red-700 line-through dark:bg-red-950/50 dark:text-red-400">
								{v}
							</span>
						))}
						{added.map((v) => (
							<span key={`+${v}`} className="rounded-sm bg-emerald-50 px-1.5 py-0.5 font-mono text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
								{v}
							</span>
						))}
					</div>
				) : null
			)}
		</div>
	);
}

function ItemDiff({ item }: { item: TransportItem }) {
	if (item.artifactType === "prompt") return <PromptDiff item={item} />;
	if (item.artifactType === "approved_models") return <ModelsDiff item={item} />;
	return <DiffTable diff={diffValues((item.before as EnforcementSnapshot).overrides ?? {}, (item.after as EnforcementSnapshot).overrides ?? {})} />;
}

function ImpactView({ impact, windowDays }: { impact: ItemImpact | undefined; windowDays: number }) {
	const m = getMessage();
	if (!impact) return null;
	const parts: React.ReactNode[] = [];
	if (impact.whereUsed === null && impact.devices === undefined) parts.push(<p key="u" className="text-stone-500 dark:text-stone-400">{m.TRANSPORT_UI_IMPACT_UNAVAILABLE}</p>);
	if (impact.whereUsed) {
		parts.push(
			impact.whereUsed.length ? (
				<div key="w" className="flex flex-col gap-0.5">
					<span className="font-medium text-stone-600 dark:text-stone-300">{m.TRANSPORT_UI_WHERE_USED}</span>
					<ul className="flex flex-col gap-0.5">
						{impact.whereUsed.slice(0, 10).map((u, i) => (
							<li key={`${u.kind}-${u.name}-${i}`} className="text-stone-700 dark:text-stone-300">
								{u.kind === "api_key" ? m.TRANSPORT_UI_USED_BY_KEY(u.name, u.calls) : m.TRANSPORT_UI_USED_BY_SERVICE(u.name, u.calls, windowDays, u.detail || "")}
							</li>
						))}
					</ul>
				</div>
			) : (
				<p key="w" className="text-stone-500 dark:text-stone-400">
					{m.TRANSPORT_UI_NOT_USED}
				</p>
			)
		);
	}
	for (const c of impact.cost ?? []) {
		const saving = c.monthlyDelta < 0;
		parts.push(
			<p key={`c-${c.model}`} className={saving ? "font-medium text-emerald-700 dark:text-emerald-400" : "font-medium text-amber-700 dark:text-amber-400"} data-testid="transport-cost-impact">
				{m.TRANSPORT_UI_COST_IMPACT(c.model, c.replacement, formatPerCall(c.perCallBefore), formatPerCall(c.perCallAfter), c.calls, windowDays, `${saving ? "−" : "+"}${formatMoney(Math.abs(c.monthlyDelta))}`)}
			</p>
		);
	}
	if (impact.evaluation !== undefined) {
		const e = impact.evaluation;
		parts.push(
			<p key="e" className="text-stone-700 dark:text-stone-300">
				{e ? m.TRANSPORT_UI_EVAL(e.suite, e.status, e.passRate === null ? "—" : `${Math.round(e.passRate * 100)}%`, e.regressions) : m.TRANSPORT_UI_NO_EVAL}
			</p>
		);
	}
	if (typeof impact.devices === "number") parts.push(<p key="d" className="text-stone-700 dark:text-stone-300">{m.TRANSPORT_UI_DEVICES(impact.devices)}</p>);
	return <div className="flex flex-col gap-1.5 text-xs">{parts}</div>;
}

const NEEDS_REASON: TransportAction[] = ["reject", "rollback"];

export default function TransportDetail({ id, onChanged, onClose }: { id: string; onChanged: () => void; onClose: () => void }) {
	const m = getMessage();
	const { data, error, fireRequest, isLoading } = useFetchWrapper<DetailData>();
	const impactFetch = useFetchWrapper<{ impact: TransportImpact }>();
	const step = useFetchWrapper<unknown>();
	const [reason, setReason] = useState("");
	const [confirming, setConfirming] = useState<TransportAction | null>(null);
	const [err, setErr] = useState("");

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/transports/${encodeURIComponent(id)}`, responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [id]);
	useEffect(() => {
		setConfirming(null);
		setReason("");
		setErr("");
		load();
	}, [load]);
	const detail = data as DetailData | null;
	useEffect(() => {
		if (!detail || detail.transport.id !== id || detail.auditor) return;
		impactFetch.fireRequest({ requestType: "GET", url: `/api/governance/transports/${encodeURIComponent(id)}/impact`, responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [detail?.transport.id, detail?.auditor, id]);

	const send = (action: TransportAction) => {
		setErr("");
		const requester = action === "submit" || action === "withdraw";
		step.fireRequest({
			requestType: requester ? "PATCH" : "POST",
			url: `/api/governance/transports/${encodeURIComponent(id)}${requester ? "" : "/review"}`,
			responseDataKey: "data",
			body: JSON.stringify({ action, ...(reason.trim() ? { reason: reason.trim() } : {}) }),
			successCb: () => {
				toast.success(m.TRANSPORT_UI_STEP_DONE(m.TRANSPORT_ACTION_LABELS[action]), { id: "transport-step" });
				setConfirming(null);
				setReason("");
				load();
				onChanged();
			},
			failureCb: (message?: string) => {
				setErr(message || m.TRANSPORT_UI_SAVE_FAILED);
				toast.error(message || m.TRANSPORT_UI_SAVE_FAILED, { id: "transport-step" });
			},
		});
	};

	if (error && (!detail || detail.transport.id !== id)) {
		return (
			<Panel title={m.TRANSPORT_UI_DETAIL_TITLE}>
				<p className="text-sm text-red-700 dark:text-red-400">{typeof error === "string" ? error : m.TRANSPORT_UI_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" className="mt-2" onClick={load}>
					{m.CONTROLS_RETRY}
				</Button>
			</Panel>
		);
	}
	if (!detail || detail.transport.id !== id) return isLoading ? <IntermediateState type="loading" /> : null;

	const t = detail.transport;
	const name = (userId: string | null) => (userId ? detail.names[userId] || userId : "");
	const actions = detail.nextActions;
	const impact = (impactFetch.data as { impact: TransportImpact } | null)?.impact;
	const busy = step.isLoading;
	const reasonOk = reason.trim().length >= TRANSPORT_LIMITS.reasonMin;

	return (
		<Panel
			title={`${t.reference} · ${t.title}`}
			actions={
				<Button size="sm" variant="ghost" onClick={onClose} aria-label={m.TRANSPORT_UI_CLOSE}>
					<X className="h-4 w-4" />
				</Button>
			}
		>
			<div className="flex flex-col gap-5" data-testid="transport-detail">
				<div className="flex flex-wrap items-center gap-2 text-sm">
					<TransportStatusBadge status={t.status} />
					<span className="inline-flex items-center gap-1 font-medium text-stone-800 dark:text-stone-200">
						{t.sourceEnvironment}
						<ArrowRight className="h-3.5 w-3.5" aria-hidden />
						{t.targetEnvironment}
					</span>
					<span className="text-xs text-stone-500 dark:text-stone-400">
						{m.TRANSPORT_UI_REQUESTED_BY(name(t.requesterUserId), when(t.createdAt))}
						{t.approverUserId ? ` · ${m.TRANSPORT_UI_DECIDED_BY(name(t.approverUserId), when(t.decidedAt))}` : ""}
						{t.releasedByUserId ? ` · ${m.TRANSPORT_UI_RELEASED_BY(name(t.releasedByUserId), when(t.releasedAt))}` : ""}
					</span>
				</div>
				{t.description ? <p className="whitespace-pre-wrap text-sm text-stone-700 dark:text-stone-300">{t.description}</p> : null}
				{t.decisionReason ? (
					<p className="text-xs text-stone-600 dark:text-stone-400">
						<span className="font-medium">{t.status === "rejected" ? m.TRANSPORT_UI_REJECTION_REASON : m.TRANSPORT_UI_APPROVAL_NOTE}</span> {t.decisionReason}
					</p>
				) : null}
				{t.rollbackReason ? (
					<p className="text-xs text-orange-700 dark:text-orange-400" data-testid="transport-rollback-reason">
						<span className="font-medium">{m.TRANSPORT_UI_ROLLBACK_REASON}</span> {t.rollbackReason}
					</p>
				) : null}

				{/* Steps */}
				{actions.length ? (
					<div className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="transport-actions">
						{actions.some((a) => NEEDS_REASON.includes(a) || a === "approve") ? (
							<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
								{m.TRANSPORT_UI_REASON_LABEL(TRANSPORT_LIMITS.reasonMin)}
								<Textarea rows={2} className="text-sm" maxLength={TRANSPORT_LIMITS.reason} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} />
							</label>
						) : null}
						<div className="flex flex-wrap gap-2">
							{actions.map((action) => {
								const destructive = action === "reject" || action === "rollback" || action === "withdraw";
								const confirm = action === "release" || action === "rollback";
								if (confirm && confirming === action) {
									return (
										<span key={action} role="alertdialog" aria-label={m.TRANSPORT_ACTION_LABELS[action]} className="flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
											{action === "release" ? m.TRANSPORT_UI_CONFIRM_RELEASE(t.targetEnvironment) : m.TRANSPORT_UI_CONFIRM_ROLLBACK(t.targetEnvironment)}
											<DemoReadOnly>
												<Button size="sm" variant={action === "rollback" ? "destructive" : "default"} disabled={busy || (action === "rollback" && !reasonOk)} onClick={() => send(action)}>
													{busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
													{m.TRANSPORT_UI_CONFIRM}
												</Button>
											</DemoReadOnly>
											<Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(null)}>
												{m.TRANSPORT_UI_CANCEL}
											</Button>
										</span>
									);
								}
								return (
									<DemoReadOnly key={action}>
										<Button
											size="sm"
											variant={destructive ? "outline" : "default"}
											disabled={busy || (NEEDS_REASON.includes(action) && !confirm && !reasonOk)}
											onClick={() => (confirm ? setConfirming(action) : send(action))}
											data-testid={`transport-action-${action}`}
										>
											{m.TRANSPORT_ACTION_LABELS[action]}
										</Button>
									</DemoReadOnly>
								);
							})}
						</div>
						<StepError err={err} />
					</div>
				) : detail.canManage && detail.own && t.status === "submitted" ? (
					<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400" data-testid="transport-self-approval">
						<Lock className="h-3.5 w-3.5" aria-hidden />
						{m.TRANSPORT_SELF_APPROVAL}
					</p>
				) : null}

				{/* Items: diff and impact */}
				<div className="flex flex-col gap-3">
					<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.TRANSPORT_UI_ITEMS_TITLE}</h3>
					{t.items.map((item) => (
						<div key={item.id} className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="transport-item">
							<div className="flex flex-wrap items-center gap-2 text-sm">
								<ArtifactTypeBadge type={item.artifactType} />
								<span className="font-medium text-stone-900 dark:text-stone-100">{item.artifactName}</span>
								<span className="font-mono text-xs text-stone-500 dark:text-stone-400">
									{item.fromVersion || m.TRANSPORT_UI_NONE} → {item.toVersion}
								</span>
							</div>
							<ItemDiff item={item} />
							{detail.auditor ? null : impactFetch.isLoading && !impact ? (
								<p className="text-xs text-stone-500 dark:text-stone-400">{m.TRANSPORT_UI_IMPACT_LOADING}</p>
							) : (
								<ImpactView impact={impact?.items.find((i) => i.itemId === item.id)} windowDays={impact?.windowDays ?? 7} />
							)}
						</div>
					))}
				</div>

				{/* Release log */}
				{t.releaseLog.length ? (
					<div className="flex flex-col gap-1">
						<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.TRANSPORT_UI_RELEASE_LOG}</h3>
						<ul className="flex flex-col gap-0.5 text-xs text-stone-700 dark:text-stone-300" data-testid="transport-release-log">
							{t.releaseLog.map((e, i) => (
								<li key={`${e.at}-${e.itemId}-${i}`}>
									{when(e.at)} · {m.TRANSPORT_ACTION_LABELS[e.action]} · {t.items.find((x) => x.id === e.itemId)?.artifactName || e.itemId} · {m.TRANSPORT_OUTCOME_LABELS[e.outcome] || e.outcome}
								</li>
							))}
						</ul>
					</div>
				) : null}

				{/* Timeline */}
				<div className="flex flex-col gap-1">
					<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.TRANSPORT_UI_TIMELINE}</h3>
					<ol className="flex flex-col gap-2" data-testid="transport-timeline">
						{t.events.map((e) => (
							<li key={e.id} className="flex flex-col border-l-2 border-stone-200 pl-3 text-xs dark:border-stone-700">
								<span className="font-medium text-stone-800 dark:text-stone-200">
									{m.TRANSPORT_EVENT_LABELS[e.action] || e.action}
									{e.fromStatus && e.fromStatus !== e.toStatus ? ` · ${m.TRANSPORT_STATUS_LABELS[e.fromStatus]} → ${m.TRANSPORT_STATUS_LABELS[e.toStatus]}` : ""}
								</span>
								<span className="text-stone-500 dark:text-stone-400">
									{when(e.createdAt)}
									{e.actorUserId ? ` · ${name(e.actorUserId)}` : ""}
								</span>
							</li>
						))}
					</ol>
				</div>
			</div>
		</Panel>
	);
}
