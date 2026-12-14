"use client";

/**
 * SHIELD: Security → Cases.
 *
 * Violations, data-protection events, detections and analyst stories worked
 * as cases in the current environment: the list with filters and counts, and
 * one case with its evidence, its timeline (every step, who and when, and
 * comments), and the next steps. Who a case is about is a pseudonym until
 * someone allowed reveals it. The server checks the permission on every
 * change; without it the case reads and no forms show.
 */

// SHIELD: cost behind everything — each case's activity cost.
import CostChip from "@/components/(playground)/cost/cost-chip";
import { useEntityCosts } from "@/components/(playground)/cost/use-entity-costs";
import { ENTITY_COST_API, entityCostQuery } from "@/lib/platform/cost/entity-cost-shared";
import Link from "next/link";
import { LinkedFindingLink } from "@/components/(playground)/workspaces/drawers/governance-records";
// SHIELD: Investigate an issue — a case opens Security's Investigate page, prefilled.
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { emailThreatFromRef, emailThreatHref } from "@/lib/security/email-safety/types";
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRight, Lock, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Empty, Failed, Forbidden, Loading, SELECT_CLASSES, useAlertsData } from "@/components/(playground)/alerts/parts";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { personName } from "@/lib/platform/governance/report-format";
import {
	CASE_LIMITS,
	CASE_SEVERITIES,
	DISMISS_REASONS,
	type CaseAction,
	type CaseDetail,
	type CaseFlags,
	type CaseSeverity,
	type CaseView,
	type CasesSummary,
	type DismissReason,
} from "@/lib/platform/cases/types";
import { formatDateTime } from "@/utils/date";
// SHIELD: investigation detail pages — the case on its own Details / Timeline / Evidence page.
import { caseDetailHref } from "@/lib/investigation/shared";
import CaseInvestigation from "./case-investigation";
import { CaseSeverityBadge, CaseStatusBadge, DueText, SubjectReveal, casesApi } from "./parts";
import { cn } from "@/lib/utils";

type ListData = CaseFlags & { cases: CaseView[]; summary: CasesSummary };
type DetailData = CaseFlags & { case: CaseDetail; nextActions: CaseAction[]; names: Record<string, string> };
type Assignees = { assignees: { id: string; name: string }[]; me: string };

const STATUS_FILTERS = ["open", "new", "investigating", "escalated", "resolved", "dismissed", ""] as const;

function useAssignees() {
	const [load] = useAlertsData<Assignees>("/api/cases/assignees");
	return load.state === "ready" ? load.data : { assignees: [], me: "" };
}

function NewCaseDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
	const m = getMessage();
	const { assignees } = useAssignees();
	const [form, setForm] = useState({ title: "", description: "", severity: "medium" as CaseSeverity, assigneeUserId: "" });
	const [busy, setBusy] = useState(false);
	const save = async () => {
		setBusy(true);
		try {
			const data = await casesApi<{ cases: CaseView[] }>("/api/cases", { method: "POST", body: JSON.stringify({ ...form, assigneeUserId: form.assigneeUserId || null }) });
			toast.success(m.CASE_CREATED, { id: "case" });
			if (data.cases[0]) onCreated(data.cases[0].id);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.CASE_SAVE_FAILED, { id: "case" });
		} finally {
			setBusy(false);
		}
	};
	return (
		<Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
			<DialogContent className="max-w-lg">
				<DialogHeader>
					<DialogTitle>{m.CASE_NEW_TITLE}</DialogTitle>
				</DialogHeader>
				<div className="grid gap-3 sm:grid-cols-2" data-testid="case-new">
					<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300 sm:col-span-2">
						{m.CASE_FIELD_TITLE}
						<Input className="h-8 text-sm" maxLength={CASE_LIMITS.title} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
					</label>
					<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300 sm:col-span-2">
						{m.CASE_FIELD_DESCRIPTION}
						<Textarea rows={3} className="text-sm" maxLength={CASE_LIMITS.description} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
					</label>
					<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.CASE_FIELD_SEVERITY}
						<select className={cn(SELECT_CLASSES, "h-8 text-xs")} value={form.severity} onChange={(e) => setForm((f) => ({ ...f, severity: e.target.value as CaseSeverity }))}>
							{CASE_SEVERITIES.map((s) => (
								<option key={s} value={s}>
									{m.CASE_SEVERITY_LABELS[s]}
								</option>
							))}
						</select>
					</label>
					<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.CASE_FIELD_ASSIGNEE}
						<select className={cn(SELECT_CLASSES, "h-8 text-xs")} value={form.assigneeUserId} onChange={(e) => setForm((f) => ({ ...f, assigneeUserId: e.target.value }))}>
							<option value="">{m.CASE_UNASSIGNED}</option>
							{assignees.map((a) => (
								<option key={a.id} value={a.id}>
									{a.name}
								</option>
							))}
						</select>
					</label>
					<p className="text-xs text-stone-500 dark:text-stone-400 sm:col-span-2">{m.CASE_SLA_HINT}</p>
				</div>
				<DialogFooter className="gap-2">
					<Button size="sm" variant="outline" disabled={busy} onClick={onClose}>
						{m.CASE_CANCEL}
					</Button>
					<DemoReadOnly>
						<Button size="sm" disabled={busy || !form.title.trim()} onClick={save}>
							{m.CASE_CREATE}
						</Button>
					</DemoReadOnly>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function StepForms({ detail, onDone }: { detail: DetailData; onDone: () => void }) {
	const m = getMessage();
	const c = detail.case;
	const { assignees, me } = useAssignees();
	const [resolution, setResolution] = useState("");
	const [reason, setReason] = useState<DismissReason | "">("");
	const [note, setNote] = useState("");
	const [raiseFinding, setRaiseFinding] = useState(false);
	const [comment, setComment] = useState("");
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		setResolution("");
		setReason("");
		setNote("");
		setRaiseFinding(false);
	}, [c.id, c.status]);

	const send = async (url: string, method: string, body: Record<string, unknown>, done = m.CASE_SAVED) => {
		setBusy(true);
		try {
			await casesApi(url, { method, body: JSON.stringify(body) });
			toast.success(done, { id: "case-step" });
			onDone();
			return true;
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.CASE_SAVE_FAILED, { id: "case-step" });
			return false;
		} finally {
			setBusy(false);
		}
	};
	const step = (body: Record<string, unknown>) => send(`/api/cases/${encodeURIComponent(c.id)}`, "PATCH", body);
	const open = c.status !== "resolved" && c.status !== "dismissed";
	const can = (a: CaseAction) => detail.nextActions.includes(a);

	return (
		<div className="flex flex-col gap-3 border-t border-stone-100 pt-3 dark:border-stone-800" data-testid="case-actions">
			{open ? (
				<div className="flex flex-wrap items-end gap-2">
					<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.CASE_FIELD_ASSIGNEE}
						<select
							aria-label={m.CASE_FIELD_ASSIGNEE}
							className={cn(SELECT_CLASSES, "h-8 w-56 text-xs")}
							value={c.assigneeUserId ?? ""}
							disabled={busy}
							onChange={(e) => step({ action: "assign", assigneeUserId: e.target.value || null })}
						>
							<option value="">{m.CASE_UNASSIGNED}</option>
							{assignees.map((a) => (
								<option key={a.id} value={a.id}>
									{a.name}
								</option>
							))}
						</select>
					</label>
					{me && c.assigneeUserId !== me ? (
						<DemoReadOnly>
							<Button size="sm" variant="outline" disabled={busy} onClick={() => step({ action: "assign", assigneeUserId: me })}>
								{m.CASE_ASSIGN_TO_ME}
							</Button>
						</DemoReadOnly>
					) : null}
					{can("start") ? (
						<DemoReadOnly>
							<Button size="sm" disabled={busy} onClick={() => step({ action: "start" })}>
								{m.CASE_ACTION_LABELS.start}
							</Button>
						</DemoReadOnly>
					) : null}
				</div>
			) : null}
			{can("escalate") ? (
				<div className="flex flex-wrap items-center gap-3">
					<DemoReadOnly>
						<Button size="sm" variant="outline" disabled={busy} onClick={() => step({ action: "escalate", ...(raiseFinding ? { raiseFinding: true } : {}) })}>
							{m.CASE_ACTION_LABELS.escalate}
						</Button>
					</DemoReadOnly>
					<label className={`flex items-center gap-1.5 text-xs ${detail.canRaiseFinding ? "text-stone-700 dark:text-stone-300" : "text-stone-400 dark:text-stone-500"}`} title={detail.canRaiseFinding ? undefined : m.CASE_FINDING_NOT_ALLOWED}>
						<input type="checkbox" checked={raiseFinding} disabled={!detail.canRaiseFinding} onChange={(e) => setRaiseFinding(e.target.checked)} />
						{m.CASE_RAISE_FINDING}
					</label>
				</div>
			) : null}
			{can("resolve") ? (
				<div className="flex flex-col gap-2">
					<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.CASE_FIELD_RESOLUTION}
						<Textarea rows={2} className="text-sm" maxLength={CASE_LIMITS.resolution} value={resolution} onChange={(e) => setResolution(e.target.value)} disabled={busy} />
					</label>
					<DemoReadOnly>
						<Button size="sm" className="w-fit" disabled={busy || !resolution.trim()} onClick={() => step({ action: "resolve", resolution })}>
							{m.CASE_ACTION_LABELS.resolve}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			{can("dismiss") ? (
				<div className="flex flex-wrap items-end gap-2">
					<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.CASE_FIELD_DISMISS_REASON}
						<select aria-label={m.CASE_FIELD_DISMISS_REASON} className={cn(SELECT_CLASSES, "h-8 w-48 text-xs")} value={reason} onChange={(e) => setReason(e.target.value as DismissReason | "")}>
							<option value="">{m.CASE_CHOOSE}</option>
							{DISMISS_REASONS.map((r) => (
								<option key={r} value={r}>
									{m.CASE_DISMISS_REASON_LABELS[r]}
								</option>
							))}
						</select>
					</label>
					<label className="flex min-w-[220px] flex-1 flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.CASE_FIELD_NOTE}
						<Input className="h-8 text-sm" maxLength={CASE_LIMITS.resolution} value={note} onChange={(e) => setNote(e.target.value)} />
					</label>
					<DemoReadOnly>
						<Button size="sm" variant="outline" disabled={busy || !reason || (reason === "other" && !note.trim())} onClick={() => step({ action: "dismiss", dismissReason: reason, note })}>
							{m.CASE_ACTION_LABELS.dismiss}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			{can("reopen") ? (
				<DemoReadOnly>
					<Button size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => step({ action: "reopen" })}>
						{m.CASE_ACTION_LABELS.reopen}
					</Button>
				</DemoReadOnly>
			) : null}
			<div className="flex flex-col gap-2">
				<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
					{m.CASE_FIELD_COMMENT}
					<Textarea rows={2} className="text-sm" maxLength={CASE_LIMITS.comment} value={comment} onChange={(e) => setComment(e.target.value)} disabled={busy} />
				</label>
				<DemoReadOnly>
					<Button
						size="sm"
						variant="outline"
						className="w-fit"
						disabled={busy || !comment.trim()}
						onClick={async () => {
							if (await send(`/api/cases/${encodeURIComponent(c.id)}/comments`, "POST", { body: comment }, m.CASE_COMMENT_ADDED)) setComment("");
						}}
					>
						{m.CASE_ADD_COMMENT}
					</Button>
				</DemoReadOnly>
			</div>
		</div>
	);
}

function eventLine(e: CaseDetail["events"][number], names: Record<string, string>): string {
	const m = getMessage();
	const what = m.CASE_EVENT_LABELS[e.action] || e.action;
	return e.actorUserId ? m.CASE_EVENT_BY(what, personName(e.actorUserId, names)) : what;
}

/** SHIELD: Investigate an issue — the case as a question over the day before it was opened, on Security's page when this workspace may open it. */
function caseInvestigateHref(c: { title: string; createdAt: string }, inWorkspace: (href: string) => string | null): string | null {
	const at = Date.parse(c.createdAt);
	const params = new URLSearchParams({ q: getMessage().ISSUE_PREFILL_CASE(c.title).slice(0, 2_000) });
	if (Number.isFinite(at)) {
		params.set("from", new Date(at - 24 * 3_600_000).toISOString());
		params.set("to", new Date(Math.min(Date.now(), at + 3_600_000)).toISOString());
	}
	return inWorkspace(`/security/investigate?${params.toString()}`);
}

function CaseDetailView({ id, onChanged }: { id: string; onChanged: () => void }) {
	const m = getMessage();
	const [load, reload] = useAlertsData<DetailData>(`/api/cases/${encodeURIComponent(id)}`);
	const inWorkspace = useWorkspaceHref();
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const detail = load.data;
	const c = detail.case;
	const changed = () => {
		reload();
		onChanged();
	};
	return (
		<Panel title={c.title} actions={<CaseStatusBadge status={c.status} />}>
			<div className="flex flex-col gap-4" data-testid="case-detail">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-300">
					<CaseSeverityBadge severity={c.severity} />
					<span>{m.CASE_SOURCE_LABELS[c.source] || c.source}</span>
					<DueText dueAt={c.slaDueAt} breached={c.breached} />
					<span>{c.assigneeUserId ? m.CASE_ASSIGNED_TO(personName(c.assigneeUserId, detail.names)) : m.CASE_UNASSIGNED}</span>
					<SubjectReveal target="case" id={c.id} alias={c.subjectAlias} subjectType={c.subjectType} canReveal={detail.canReveal} />
					{c.findingId ? (
						// SHIELD: workspace isolation — the finding is Compliance's page; it opens the finding's summary panel here.
						<LinkedFindingLink caseId={c.id}>{m.CASE_LINKED_FINDING}</LinkedFindingLink>
					) : null}
					{caseInvestigateHref(c, inWorkspace) ? (
						<Link href={caseInvestigateHref(c, inWorkspace)!} className="text-sky-700 hover:underline dark:text-sky-400">
							{m.ISSUE_FROM_PROBLEM}
						</Link>
					) : null}
					{c.detectionRuleId ? (
						<Link href={`/rule-engine/detections/${encodeURIComponent(c.detectionRuleId)}`} className="text-sky-700 hover:underline dark:text-sky-400">
							{m.CASE_LINKED_RULE}
						</Link>
					) : null}
					<Link href={caseDetailHref(c.id)} className="font-medium text-sky-700 hover:underline dark:text-sky-400" data-testid="case-details-link">
						{m.INVT_OPEN_DETAILS}
					</Link>
				</div>
				{c.description ? <p className="whitespace-pre-wrap text-sm text-stone-800 dark:text-stone-200">{c.description}</p> : null}
				{c.resolution ? (
					<div className="flex flex-col gap-0.5">
						<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{c.status === "dismissed" ? m.CASE_DISMISSED_BECAUSE(m.CASE_DISMISS_REASON_LABELS[c.dismissReason ?? "other"]) : m.CASE_FIELD_RESOLUTION}</span>
						<p className="whitespace-pre-wrap text-sm text-stone-800 dark:text-stone-200">{c.resolution}</p>
					</div>
				) : null}

				<div className="flex flex-col gap-2">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.CASE_EVIDENCE_TITLE(c.evidence.length)}</span>
					{c.evidence.length ? (
						<ul className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-300" data-testid="case-evidence">
							{c.evidence.map((e) => (
								<li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-l-2 border-stone-200 pl-3 dark:border-stone-700">
									<span className="font-medium">{m.CASE_EVIDENCE_KIND_LABELS[e.kind]}</span>
									{e.occurredAt ? <span className="tabular-nums text-stone-500 dark:text-stone-400">{formatDateTime(e.occurredAt)}</span> : null}
									{e.facts.policyName || e.facts.category ? <span>{e.facts.policyName || m.CASE_CATEGORY_LABELS[e.facts.category ?? ""] || e.facts.category}</span> : null}
									{e.facts.outcome ? <span>{m.REVIEW_GUARD_OUTCOME_LABELS[e.facts.outcome] || e.facts.outcome}</span> : null}
									{e.facts.tool ? <span>{e.facts.tool}</span> : null}
									{e.facts.kinds?.length ? <span className="font-mono">{e.facts.kinds.join(", ")}</span> : null}
									{e.facts.count !== undefined ? <span>{m.CASE_EVIDENCE_COUNT(e.facts.count)}</span> : null}
									{e.kind === "story" ? (
										<Link href={`/analyst/findings?finding=${encodeURIComponent(e.ref)}`} className="text-sky-700 hover:underline dark:text-sky-400">
											{m.CASE_OPEN_SOURCE}
										</Link>
									) : null}
									{/* SHIELD: email safety screen — an email campaign's evidence opens the kept email's record. */}
									{emailThreatFromRef(e.ref) && inWorkspace(emailThreatHref(emailThreatFromRef(e.ref)!)) ? (
										<Link href={inWorkspace(emailThreatHref(emailThreatFromRef(e.ref)!))!} className="text-sky-700 hover:underline dark:text-sky-400">
											{m.CASE_OPEN_SOURCE}
										</Link>
									) : null}
								</li>
							))}
						</ul>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.CASE_EVIDENCE_EMPTY}</p>
					)}
				</div>

				<CaseInvestigation caseId={c.id} canManage={detail.canManage} closed={!!c.closedAt} onLinked={changed} />

				{/* SHIELD: AI attack story — how the attack went, step by step, on its own Security screen. */}
				<Link href={`/security/investigate?case=${encodeURIComponent(c.id)}`} className="w-fit text-sm text-sky-700 hover:underline dark:text-sky-400" data-testid="case-attack-story-link">
					{m.ATTACK_STORY_OPEN}
				</Link>

				{detail.canManage ? (
					<StepForms detail={detail} onDone={changed} />
				) : (
					<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
						<Lock className="h-3.5 w-3.5" />
						{m.CASE_READ_ONLY}
					</p>
				)}

				<div className="flex flex-col gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.CASE_TIMELINE}</span>
					<ol className="flex flex-col gap-2" data-testid="case-timeline">
						{c.events.map((e) => (
							<li key={e.id} className="flex flex-col border-l-2 border-stone-200 pl-3 text-xs dark:border-stone-700">
								<span className="font-medium text-stone-800 dark:text-stone-200">{eventLine(e, detail.names)}</span>
								<span className="text-stone-500 dark:text-stone-400">
									{formatDateTime(e.at)}
									{e.fromStatus && e.toStatus && e.fromStatus !== e.toStatus ? ` · ${m.CASE_STATUS_LABELS[e.fromStatus]} → ${m.CASE_STATUS_LABELS[e.toStatus]}` : ""}
								</span>
								{e.body ? <p className="mt-0.5 whitespace-pre-wrap text-sm text-stone-800 dark:text-stone-200">{e.body}</p> : null}
							</li>
						))}
					</ol>
				</div>
			</div>
		</Panel>
	);
}

export default function Cases() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const [status, setStatus] = useState(() => searchParams.get("status") ?? "open");
	const [severity, setSeverity] = useState(() => searchParams.get("severity") || "");
	const [assignee, setAssignee] = useState(() => searchParams.get("assignee") || "");
	const [breached, setBreached] = useState(() => searchParams.get("breached") === "1");
	const [selected, setSelected] = useState(() => searchParams.get("case") || "");
	const [creating, setCreating] = useState(false);
	const query = new URLSearchParams(Object.entries({ status, severity, assignee, breached: breached ? "1" : "" }).filter(([, v]) => v)).toString();
	const [load, reload] = useAlertsData<ListData>(`/api/cases?${query}`);
	// SHIELD: cost behind everything — what the activity behind each listed case cost, from its attack story; one read for the page after it renders.
	const caseIds = load.state === "ready" ? load.data.cases.map((c) => c.id) : [];
	const caseCosts = useEntityCosts(caseIds.length ? `${ENTITY_COST_API.security}?${entityCostQuery({ kind: "case", ids: caseIds })}` : null);

	const select = (id: string) => {
		setSelected(id);
		router.replace(id ? `/cases?case=${encodeURIComponent(id)}` : "/cases", { scroll: false });
	};

	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const list = load.data;
	const s = list.summary;

	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-stone-600 dark:text-stone-300">{m.CASES_INTRO}</p>
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<Tile label={m.CASES_TILE_OPEN} value={s.open} />
				<Tile label={m.CASES_TILE_UNASSIGNED} value={s.unassigned} tone={s.unassigned ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile label={m.CASES_TILE_BREACHED} value={s.breached} tone={s.breached ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile label={m.CASES_TILE_ESCALATED} value={s.escalated} />
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<select aria-label={m.CASES_FILTER_STATUS} className={cn(SELECT_CLASSES, "h-8 w-44 text-xs")} value={status} onChange={(e) => setStatus(e.target.value)}>
					{STATUS_FILTERS.map((st) => (
						<option key={st || "all"} value={st}>
							{st === "open" ? m.CASES_FILTER_OPEN : st ? m.CASE_STATUS_LABELS[st] : m.CASES_FILTER_ANY_STATUS}
						</option>
					))}
				</select>
				<select aria-label={m.CASES_FILTER_SEVERITY} className={cn(SELECT_CLASSES, "h-8 w-40 text-xs")} value={severity} onChange={(e) => setSeverity(e.target.value)}>
					<option value="">{m.CASES_FILTER_ANY_SEVERITY}</option>
					{CASE_SEVERITIES.map((sv) => (
						<option key={sv} value={sv}>
							{m.CASE_SEVERITY_LABELS[sv]}
						</option>
					))}
				</select>
				<select aria-label={m.CASES_FILTER_ASSIGNEE} className={cn(SELECT_CLASSES, "h-8 w-40 text-xs")} value={assignee} onChange={(e) => setAssignee(e.target.value)}>
					<option value="">{m.CASES_FILTER_ANYONE}</option>
					<option value="me">{m.CASES_FILTER_ME}</option>
					<option value="none">{m.CASE_UNASSIGNED}</option>
				</select>
				<label className="flex items-center gap-1.5 text-xs text-stone-700 dark:text-stone-300">
					<input type="checkbox" checked={breached} onChange={(e) => setBreached(e.target.checked)} />
					{m.CASES_FILTER_BREACHED}
				</label>
				<div className="ml-auto flex gap-2">
					<Link href="/cases/review" className="inline-flex h-8 items-center rounded-md border border-stone-200 px-3 text-xs font-medium text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800">
						{m.SIDEBAR_REVIEW_QUEUE}
					</Link>
					{list.canManage ? (
						<DemoReadOnly>
							<Button size="sm" onClick={() => setCreating(true)}>
								<Plus className="mr-1.5 h-3.5 w-3.5" />
								{m.CASE_NEW_TITLE}
							</Button>
						</DemoReadOnly>
					) : (
						<Button size="sm" disabled title={m.CASE_READ_ONLY}>
							<Lock className="mr-1.5 h-3.5 w-3.5" />
							{m.CASE_NEW_TITLE}
						</Button>
					)}
				</div>
			</div>

			{creating ? (
				<NewCaseDialog
					onClose={() => setCreating(false)}
					onCreated={(id) => {
						setCreating(false);
						reload();
						select(id);
					}}
				/>
			) : null}

			<Panel title={m.CASES_PANEL_TITLE(list.cases.length)}>
				{!list.cases.length ? (
					<Empty>{s.total ? m.CASES_NO_MATCHES : m.CASES_EMPTY}</Empty>
				) : (
					<ul data-testid="cases-list">
						{list.cases.map((c) => (
							<li key={c.id} className="flex items-center gap-2 border-b border-stone-100 last:border-0 dark:border-stone-800/60">
								<button
									type="button"
									onClick={() => select(c.id === selected ? "" : c.id)}
									aria-expanded={c.id === selected}
									className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left hover:bg-stone-50 dark:hover:bg-stone-800/40 ${c.id === selected ? "bg-stone-50 dark:bg-stone-800/40" : ""}`}
								>
									<ChevronRight className="h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
									<span className="min-w-0 flex-1 text-sm font-medium text-stone-900 dark:text-stone-100">{c.title}</span>
									{c.subjectAlias ? <span className="font-mono text-xs text-stone-500 dark:text-stone-400">{m.CASE_SUBJECT_ALIAS(c.subjectType === "machine" ? m.CASE_SUBJECT_MACHINE : m.CASE_SUBJECT_PERSON, c.subjectAlias)}</span> : null}
									<span className="text-xs text-stone-500 dark:text-stone-400">{m.CASE_EVIDENCE_COUNT(c.evidenceCount)}</span>
									<DueText dueAt={c.slaDueAt} breached={c.breached} />
									<CaseSeverityBadge severity={c.severity} />
									<CaseStatusBadge status={c.status} />
								</button>
								{caseCosts.state === "ok" && caseCosts.report?.costs[c.id] ? (
									<span className="shrink-0 pr-2" title={m.COST_CASE_TITLE}>
										<span className="sr-only">{m.COST_CASE_COLUMN}</span>
										<CostChip cost={caseCosts.report.costs[c.id]} />
									</span>
								) : null}
							</li>
						))}
					</ul>
				)}
			</Panel>

			{selected ? <CaseDetailView key={selected} id={selected} onChanged={reload} /> : null}
		</div>
	);
}
