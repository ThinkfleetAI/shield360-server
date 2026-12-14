"use client";

/**
 * SHIELD: activity provenance — one record, opened: every field, grouped the
 * way a reviewer asks about an action (what, on what, where, as whom, under
 * whose authority, what policy said, what it cost), with the chain of
 * delegation and links to the trace, violations, inventory, risk and
 * findings.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import IntermediateState from "@/components/(playground)/intermediate-state";
import getMessage from "@/constants/messages";
import type { ProvenanceRow } from "@/lib/platform/provenance/queries";
import type { DelegationHop } from "@/lib/platform/provenance/record";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import {
	actionTypeLabel,
	approvalLabel,
	decisionLabel,
	hopTypeLabel,
	PrivilegeBadge,
	privilegeReasonLabel,
	ResultBadge,
	sourceLabel,
	usd,
} from "./labels";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

export function Field({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
	const empty = value === "" || value === null || value === undefined;
	return (
		<>
			<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className={`min-w-0 wrap-break-word text-stone-900 dark:text-stone-100 ${mono ? "font-mono text-xs" : ""}`}>{empty ? "—" : value}</dd>
		</>
	);
}

export function Group({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<section className="space-y-2">
			<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</h3>
			<dl className="grid grid-cols-[10rem_1fr] gap-x-3 gap-y-1.5 text-sm">{children}</dl>
		</section>
	);
}

/** The chain of delegation, earliest first: human → agent → sub-agent → tool. */
export function DelegationChain({ hops }: { hops: DelegationHop[] }) {
	const m = getMessage();
	if (!hops.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.PROVENANCE_DELEGATION_EMPTY}</p>;
	return (
		<ol className="space-y-1.5 text-sm">
			{hops.map((hop, i) => (
				<li key={`${hop.type}-${hop.id}-${i}`} className="flex flex-wrap items-baseline gap-x-2">
					<span className="tabular-nums text-xs text-stone-400 dark:text-stone-500">{i + 1}.</span>
					<span className="rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs text-stone-600 dark:bg-stone-800 dark:text-stone-300">{hopTypeLabel(hop.type)}</span>
					<span className="font-medium text-stone-900 dark:text-stone-100">{hop.id}</span>
					{hop.grant ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.PROVENANCE_DELEGATION_GRANT(hop.grant)}</span> : null}
					{hop.session ? <span className="font-mono text-xs text-stone-400 dark:text-stone-500">{hop.session}</span> : null}
				</li>
			))}
		</ol>
	);
}

type Detail = { record: ProvenanceRow; approvals: ProvenanceRow[] };

export default function ProvenanceDetailSheet({ recordId, onClose, onSession }: { recordId: string | null; onClose: () => void; onSession: (id: string) => void }) {
	const m = getMessage();
	const [state, setState] = useState<{ status: "idle" | "loading" | "error" | "missing" } | { status: "ready"; detail: Detail }>({ status: "idle" });

	useEffect(() => {
		if (!recordId) return;
		let cancelled = false;
		setState({ status: "loading" });
		fetch(`/api/provenance/record?id=${encodeURIComponent(recordId)}`, { headers: getRequestHeaders({}) })
			.then(async (response) => {
				if (cancelled) return;
				if (response.status === 404) return setState({ status: "missing" });
				if (!response.ok) return setState({ status: "error" });
				const body = (await response.json()) as { data: Detail };
				if (!cancelled) setState({ status: "ready", detail: body.data });
			})
			.catch(() => !cancelled && setState({ status: "error" }));
		return () => {
			cancelled = true;
		};
	}, [recordId]);

	return (
		<Sheet open={!!recordId} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
				<SheetHeader>
					<SheetTitle>{m.PROVENANCE_DETAIL_TITLE}</SheetTitle>
					<SheetDescription>{m.PROVENANCE_DETAIL_DESCRIPTION}</SheetDescription>
				</SheetHeader>
				{state.status === "loading" || state.status === "idle" ? <IntermediateState type="loading" /> : null}
				{state.status === "error" ? <p className="mt-4 text-sm text-red-600 dark:text-red-400">{m.PROVENANCE_LOAD_FAILED}</p> : null}
				{state.status === "missing" ? <p className="mt-4 text-sm text-stone-500 dark:text-stone-400">{m.PROVENANCE_NOT_FOUND}</p> : null}
				{state.status === "ready" ? <RecordFields detail={state.detail} onSession={onSession} /> : null}
			</SheetContent>
		</Sheet>
	);
}

function RecordFields({ detail, onSession }: { detail: Detail; onSession: (id: string) => void }) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const r = detail.record;
	const t = r.target;
	return (
		<div className="mt-4 space-y-6">
			<div className="flex flex-wrap items-center gap-2">
				<ResultBadge value={r.result} />
				<PrivilegeBadge value={r.privilegeLevel} />
				<span className="text-sm text-stone-600 dark:text-stone-300">{actionTypeLabel(r.actionType)}</span>
				{r.sessionId ? (
					<Button size="sm" variant="outline" className="ml-auto" onClick={() => onSession(r.sessionId)}>
						{m.PROVENANCE_OPEN_SESSION}
					</Button>
				) : null}
			</div>

			<Group title={m.PROVENANCE_GROUP_ACTION}>
				<Field label={m.PROVENANCE_FIELD_TYPE} value={actionTypeLabel(r.actionType)} />
				<Field label={m.PROVENANCE_FIELD_TOOL} value={r.actionTool} />
				<Field label={m.PROVENANCE_FIELD_TEXT} value={r.actionText || (r.actionRetained ? "" : m.PROVENANCE_TEXT_NOT_KEPT)} mono={!!r.actionText} />
				<Field label={m.PROVENANCE_FIELD_STARTED} value={formatDateTime(r.occurredAt)} />
				<Field label={m.PROVENANCE_FIELD_ENDED} value={formatDateTime(r.endedAt)} />
				<Field label={m.PROVENANCE_FIELD_DURATION} value={m.PROVENANCE_DURATION_MS(r.durationMs)} />
				<Field label={m.PROVENANCE_FIELD_RESULT} value={<ResultBadge value={r.result} />} />
				<Field label={m.PROVENANCE_FIELD_EXIT_CODE} value={r.exitCode === null ? "" : String(r.exitCode)} />
				<Field label={m.PROVENANCE_FIELD_ERROR} value={r.errorType} />
			</Group>

			<Group title={m.PROVENANCE_GROUP_AGENT}>
				<Field label={m.PROVENANCE_FIELD_SOURCE} value={sourceLabel(r.source)} />
				<Field label={m.PROVENANCE_FIELD_AGENT} value={[r.agent, r.agentVersion].filter(Boolean).join(" ")} />
				<Field label={m.PROVENANCE_FIELD_AGENT_ID} value={r.agentId} mono />
				<Field label={m.PROVENANCE_FIELD_MODEL} value={[r.model, r.provider && `(${r.provider})`].filter(Boolean).join(" ")} />
			</Group>

			<Group title={m.PROVENANCE_GROUP_TARGET}>
				<Field label={m.PROVENANCE_FIELD_TARGET_KIND} value={t.kind} />
				<Field label={m.PROVENANCE_FIELD_TARGET_HOST} value={t.host} mono />
				<Field label={m.PROVENANCE_FIELD_TARGET_RESOURCE} value={t.resource} mono />
				<Field label={m.PROVENANCE_FIELD_TARGET_DATABASE} value={t.database} mono />
				<Field label={m.PROVENANCE_FIELD_TARGET_CLOUD} value={[t.cloudProvider, t.cloudAccount, t.cloudRegion, t.cloudService].filter(Boolean).join(" · ")} />
				<Field label={m.PROVENANCE_FIELD_TARGET_K8S} value={[t.k8sContext, t.k8sNamespace].filter(Boolean).join(" / ")} />
				<Field label={m.PROVENANCE_FIELD_TARGET_GIT} value={t.gitRemote} mono />
				<Field label={m.PROVENANCE_FIELD_TARGET_PATH} value={t.pathCategory ? m.PROVENANCE_PATH_CATEGORY_LABELS[t.pathCategory] || t.pathCategory : ""} />
				<Field label={m.PROVENANCE_FIELD_CLOUD_RESOURCE_KEY} value={r.cloudResourceKey} mono />
			</Group>

			<Group title={m.PROVENANCE_GROUP_WHERE}>
				<Field label={m.PROVENANCE_FIELD_HOST} value={r.hostName} />
				<Field label={m.PROVENANCE_FIELD_HOST_ID} value={r.hostId} mono />
				<Field label={m.PROVENANCE_FIELD_CONTAINER} value={[r.containerId, r.runtime].filter(Boolean).join(" · ")} mono />
				<Field label={m.PROVENANCE_FIELD_OS} value={[r.osType, r.osArch].filter(Boolean).join(" / ")} />
				<Field label={m.PROVENANCE_FIELD_SHELL} value={r.shell} />
				<Field label={m.PROVENANCE_FIELD_ENVIRONMENT} value={[m.PROVENANCE_EXEC_ENVIRONMENT_LABELS[r.execEnvironment] || r.execEnvironment, r.ciProvider].filter(Boolean).join(" · ")} />
			</Group>

			<Group title={m.PROVENANCE_GROUP_SECURITY}>
				<Field label={m.PROVENANCE_FIELD_PERSON} value={r.person} />
				<Field label={m.PROVENANCE_FIELD_OS_USER} value={r.osUser} />
				<Field label={m.PROVENANCE_FIELD_SERVICE_ACCOUNT} value={r.serviceAccount} />
				<Field label={m.PROVENANCE_FIELD_CLOUD_IDENTITY} value={r.cloudIdentity} />
				<Field label={m.PROVENANCE_FIELD_PRIVILEGE} value={<PrivilegeBadge value={r.privilegeLevel} />} />
				<Field label={m.PROVENANCE_FIELD_PRIVILEGE_REASONS} value={r.privilegeReasons.map(privilegeReasonLabel).join(", ")} />
				<Field label={m.PROVENANCE_FIELD_ASSUMED_ROLE} value={r.assumedRole} />
				<Field label={m.PROVENANCE_FIELD_PERMISSION_MODE} value={r.permissionMode} />
			</Group>

			<section className="space-y-2">
				<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.PROVENANCE_GROUP_AUTHORITY}</h3>
				<p className="text-sm text-stone-600 dark:text-stone-300">{m.PROVENANCE_AUTHORITY_LINE(r.initiatingHuman || "—", r.actingPrincipal || "—")}</p>
				<DelegationChain hops={r.delegation} />
			</section>

			<Group title={m.PROVENANCE_GROUP_POLICY}>
				<Field label={m.PROVENANCE_FIELD_DECISION} value={decisionLabel(r.policyDecision)} />
				<Field label={m.PROVENANCE_FIELD_POLICY_SOURCE} value={r.policySource} />
				<Field label={m.PROVENANCE_FIELD_POLICY_NAME} value={r.policyName} />
				<Field label={m.PROVENANCE_FIELD_APPROVAL} value={approvalLine(r)} />
				<Field label={m.PROVENANCE_FIELD_OVERRIDE} value={r.overrideMarker ? m.PROVENANCE_OVERRIDE_YES : ""} />
				{detail.approvals.map((a) => (
					<Field key={a.recordId} label={m.PROVENANCE_FIELD_APPROVAL_EVENT} value={approvalLine(a)} />
				))}
			</Group>

			<Group title={m.PROVENANCE_GROUP_COST}>
				<Field label={m.PROVENANCE_FIELD_TOKENS} value={m.PROVENANCE_TOKENS(r.inputTokens, r.outputTokens)} />
				<Field label={m.PROVENANCE_FIELD_COST} value={usd(r.costUsd)} />
				<Field label={m.PROVENANCE_FIELD_TOOL_COST} value={r.toolCostUsd ? usd(r.toolCostUsd) : ""} />
				<Field label={m.PROVENANCE_FIELD_CLOUD_COST} value={r.cloudResourceKey ? m.PROVENANCE_CLOUD_COST_PENDING : ""} />
			</Group>

			<Group title={m.PROVENANCE_GROUP_CORRELATION}>
				<Field label={m.PROVENANCE_FIELD_SESSION} value={r.sessionId} mono />
				<Field label={m.PROVENANCE_FIELD_PARENT_SESSION} value={r.parentSessionId} mono />
				<Field label={m.PROVENANCE_FIELD_RUN} value={r.runId} mono />
				<Field label={m.PROVENANCE_FIELD_TRACE} value={r.traceId} mono />
				<Field label={m.PROVENANCE_FIELD_SPAN} value={r.spanId} mono />
				<Field label={m.PROVENANCE_FIELD_TOOL_CALL} value={r.toolCallId} mono />
				<Field label={m.PROVENANCE_FIELD_RECORD} value={r.recordId} mono />
				<Field label={m.PROVENANCE_FIELD_HASH} value={r.recordHash} mono />
			</Group>

			<section className="space-y-2">
				<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.PROVENANCE_GROUP_LINKS}</h3>
				<div className="flex flex-wrap gap-2 text-sm">
					{r.spanId && inWorkspace(`/telemetry/traces/${r.spanId}`) ? <LinkPill href={inWorkspace(`/telemetry/traces/${r.spanId}`)!} label={m.PROVENANCE_LINK_TRACE} /> : null}
					<LinkPill href="/compliance/policies?tab=violations" label={m.PROVENANCE_LINK_VIOLATIONS} />
					{/* SHIELD: workspace isolation — the AI inventory and risk register are Compliance's pages. */}
					<LinkPill href="/analyst/findings" label={m.PROVENANCE_LINK_FINDINGS} />
				</div>
			</section>
		</div>
	);
}

function approvalLine(r: ProvenanceRow): string {
	const m = getMessage();
	if (!r.approvalDecision) return "";
	const when = r.approvalAt ? formatDateTime(r.approvalAt) : "";
	return m.PROVENANCE_APPROVAL_LINE(approvalLabel(r.approvalDecision), r.approvalBy, when, r.permissionMode);
}

function LinkPill({ href, label }: { href: string; label: string }) {
	return (
		<Link href={href} className="rounded-full border border-stone-300 px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800">
			{label}
		</Link>
	);
}
