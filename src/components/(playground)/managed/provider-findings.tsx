"use client";

// SHIELD: managed services — Alerts → Provider findings. What the
// organisation's monitoring provider reported, and what was done about it.
// The organisation's own people acknowledge, resolve or dismiss a finding;
// a provider's staff member sees the same list and reports new ones. The
// server decides who may do which; this only offers what it would accept.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Loader2, MessageSquareWarning } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
// SHIELD: investigation detail pages — each finding on its own Details / Timeline / Evidence page (the organization's view).
import { managedFindingDetailHref } from "@/lib/investigation/shared";
// SHIELD: managed tiers — response targets, the provider's response, and action requests.
import ManagedActions, { ProposeActionForm, postJson, type ActionKind } from "@/components/(playground)/managed/managed-actions";

type Due = { kind: "none" } | { kind: "responded"; minutes: number; met: boolean | null } | { kind: "due"; minutes: number } | { kind: "overdue"; minutes: number };

type Finding = {
	id: string;
	providerName: string;
	authorName: string;
	severity: string;
	category: string;
	title: string;
	summary: string;
	recommendation: string | null;
	refs: { alerts: string[]; cases: string[]; analystFindings: string[] };
	status: string;
	statusNote: string | null;
	statusChangedAt: string | null;
	createdAt: string;
	due?: Due;
	responseNote?: string | null;
	resolvedAt?: string | null;
};
type View = { findings: Finding[]; severities: string[]; categories: string[]; statuses: string[]; canReport: boolean; sort?: "due" | "newest" };
type ActionFlags = { canPropose: boolean; kinds: ActionKind[] };

const DUE_TONE: Record<string, string> = {
	due: "border-amber-300 text-amber-700 dark:border-amber-900 dark:text-amber-300",
	overdue: "border-red-300 text-red-700 dark:border-red-900 dark:text-red-300",
	responded: "border-emerald-300 text-emerald-700 dark:border-emerald-900 dark:text-emerald-300",
};

/** "Response due in 3 h", "Response overdue by 20 min", "Responded in 12 min, within target"; null without a target. */
export function dueLabel(due: Due | undefined): string | null {
	const m = getMessage();
	if (!due || due.kind === "none") return null;
	if (due.kind === "due") return m.MANAGED_DUE_IN(m.MANAGED_DURATION(due.minutes));
	if (due.kind === "overdue") return m.MANAGED_OVERDUE(m.MANAGED_DURATION(due.minutes));
	return m.MANAGED_RESPONDED_IN(m.MANAGED_DURATION(due.minutes), due.met);
}

function ProviderResponse({ finding, onDone }: { finding: Finding; onDone: () => Promise<void> }) {
	const m = getMessage();
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const respond = async () => {
		setBusy(true);
		const result = await postJson(`/api/managed/findings/${finding.id}/respond`, { note });
		setBusy(false);
		if (!result.ok) {
			toast.error(result.err || m.MANAGED_FINDING_RESPOND_FAILED, { id: "managed-finding" });
			return;
		}
		toast.success(m.MANAGED_FINDING_RESPONDED, { id: "managed-finding" });
		setNote("");
		await onDone();
	};
	return (
		<div className="flex flex-wrap items-end gap-2">
			<Input
				value={note}
				maxLength={1000}
				placeholder={m.MANAGED_FINDING_RESPONSE_LABEL}
				aria-label={m.MANAGED_FINDING_RESPONSE_LABEL}
				onChange={(e) => setNote(e.target.value)}
				className="h-8 min-w-[220px] flex-1 text-xs"
			/>
			<Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy || !note.trim()} onClick={() => void respond()}>
				{m.MANAGED_FINDING_RESPOND}
			</Button>
		</div>
	);
}

const SEVERITY_TONE: Record<string, string> = {
	critical: "border-red-300 text-red-700 dark:border-red-900 dark:text-red-300",
	high: "border-orange-300 text-orange-700 dark:border-orange-900 dark:text-orange-300",
	medium: "border-amber-300 text-amber-700 dark:border-amber-900 dark:text-amber-300",
	low: "border-sky-300 text-sky-700 dark:border-sky-900 dark:text-sky-300",
	info: "",
};

const ALL = "all";

function ReportForm({ view, onReported }: { view: View; onReported: () => Promise<void> }) {
	const m = getMessage();
	const [severity, setSeverity] = useState("medium");
	const [category, setCategory] = useState("spend");
	const [title, setTitle] = useState("");
	const [summary, setSummary] = useState("");
	const [recommendation, setRecommendation] = useState("");
	const [saving, setSaving] = useState(false);
	const canSend = !!title.trim() && !!summary.trim() && !saving;

	const report = async () => {
		setSaving(true);
		try {
			const response = await fetch("/api/managed/findings", {
				method: "POST",
				headers: { ...getRequestHeaders({}), "Content-Type": "application/json" },
				body: JSON.stringify({ severity, category, title, summary, recommendation: recommendation || undefined }),
			});
			const body = (await response.json().catch(() => null)) as { err?: string } | null;
			if (!response.ok) {
				toast.error(body?.err || m.MANAGED_FINDING_REPORT_FAILED, { id: "managed-finding" });
				return;
			}
			toast.success(m.MANAGED_FINDING_REPORTED, { id: "managed-finding" });
			setTitle("");
			setSummary("");
			setRecommendation("");
			await onReported();
		} catch {
			toast.error(m.MANAGED_FINDING_REPORT_FAILED, { id: "managed-finding" });
		} finally {
			setSaving(false);
		}
	};

	return (
		<section className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="managed-finding-report">
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.MANAGED_FINDING_REPORT_TITLE}</h3>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_FINDING_REPORT_NOTE}</p>
			<div className="flex flex-wrap items-end gap-2">
				<div className="flex flex-col gap-1">
					<Label className="text-xs">{m.MANAGED_FINDING_SEVERITY}</Label>
					<Select value={severity} onValueChange={setSeverity}>
						<SelectTrigger className="h-8 w-[140px] text-xs" aria-label={m.MANAGED_FINDING_SEVERITY}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{view.severities.map((s) => (
								<SelectItem key={s} value={s} className="text-xs">
									{m.MANAGED_FINDING_SEVERITY_LABEL[s as keyof typeof m.MANAGED_FINDING_SEVERITY_LABEL] ?? s}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				<div className="flex flex-col gap-1">
					<Label className="text-xs">{m.MANAGED_FINDING_CATEGORY}</Label>
					<Select value={category} onValueChange={setCategory}>
						<SelectTrigger className="h-8 w-[180px] text-xs" aria-label={m.MANAGED_FINDING_CATEGORY}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{view.categories.map((c) => (
								<SelectItem key={c} value={c} className="text-xs">
									{m.MANAGED_FINDING_CATEGORY_LABEL[c as keyof typeof m.MANAGED_FINDING_CATEGORY_LABEL] ?? c}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			</div>
			<div className="flex flex-col gap-1">
				<Label htmlFor="finding-title" className="text-xs">{m.MANAGED_FINDING_TITLE_LABEL}</Label>
				<Input id="finding-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} className="h-8 text-xs" />
			</div>
			<div className="flex flex-col gap-1">
				<Label htmlFor="finding-summary" className="text-xs">{m.MANAGED_FINDING_SUMMARY_LABEL}</Label>
				<Textarea id="finding-summary" value={summary} maxLength={4000} onChange={(e) => setSummary(e.target.value)} className="min-h-[72px] text-xs" />
			</div>
			<div className="flex flex-col gap-1">
				<Label htmlFor="finding-recommendation" className="text-xs">{m.MANAGED_FINDING_RECOMMENDATION_LABEL}</Label>
				<Textarea
					id="finding-recommendation"
					value={recommendation}
					maxLength={4000}
					onChange={(e) => setRecommendation(e.target.value)}
					className="min-h-[56px] text-xs"
				/>
			</div>
			<div>
				<Button size="sm" className="h-8" onClick={report} disabled={!canSend}>
					{saving ? m.MANAGED_FINDING_REPORTING : m.MANAGED_FINDING_REPORT_BUTTON}
				</Button>
			</div>
		</section>
	);
}

function FindingCard({
	finding,
	canAct,
	highlighted,
	onChanged,
	provider,
	actions,
	onProposed,
}: {
	finding: Finding;
	canAct: boolean;
	highlighted: boolean;
	onChanged: () => Promise<void>;
	provider?: boolean;
	actions?: ActionFlags | null;
	onProposed?: () => void;
}) {
	const m = getMessage();
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const [proposing, setProposing] = useState(false);
	const due = dueLabel(finding.due);
	const open = finding.status !== "resolved" && finding.status !== "dismissed";

	const act = async (status: string) => {
		setBusy(true);
		try {
			const response = await fetch(`/api/managed/findings/${finding.id}`, {
				method: "PATCH",
				headers: { ...getRequestHeaders({}), "Content-Type": "application/json" },
				body: JSON.stringify({ status, note: note.trim() || undefined }),
			});
			const body = (await response.json().catch(() => null)) as { err?: string } | null;
			if (!response.ok) {
				toast.error(body?.err || m.MANAGED_FINDING_UPDATE_FAILED, { id: "managed-finding" });
				return;
			}
			setNote("");
			await onChanged();
		} catch {
			toast.error(m.MANAGED_FINDING_UPDATE_FAILED, { id: "managed-finding" });
		} finally {
			setBusy(false);
		}
	};

	const refCount = finding.refs.alerts.length + finding.refs.cases.length + finding.refs.analystFindings.length;

	return (
		<li
			className={`flex flex-col gap-2 rounded-md border p-3 ${highlighted ? "border-sky-400 dark:border-sky-700" : "border-stone-200 dark:border-stone-800"}`}
			data-testid="managed-finding"
		>
			<div className="flex flex-wrap items-center gap-2">
				<Badge variant="outline" className={`h-5 px-2 text-[11px] ${SEVERITY_TONE[finding.severity] ?? ""}`}>
					{m.MANAGED_FINDING_SEVERITY_LABEL[finding.severity as keyof typeof m.MANAGED_FINDING_SEVERITY_LABEL] ?? finding.severity}
				</Badge>
				<Badge variant="outline" className="h-5 px-2 text-[11px]">
					{m.MANAGED_FINDING_CATEGORY_LABEL[finding.category as keyof typeof m.MANAGED_FINDING_CATEGORY_LABEL] ?? finding.category}
				</Badge>
				<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{finding.title}</span>
				<Link href={managedFindingDetailHref(finding.id)} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400" data-testid="managed-finding-details-link">
					{m.INVT_OPEN_DETAILS}
				</Link>
				{due ? (
					<Badge variant="outline" className={`h-5 px-2 text-[11px] ${DUE_TONE[finding.due?.kind ?? ""] ?? ""}`} data-testid="managed-finding-due">
						{due}
					</Badge>
				) : null}
				<Badge variant="outline" className="ml-auto h-5 px-2 text-[11px]">
					{m.MANAGED_FINDING_STATUS_LABEL[finding.status as keyof typeof m.MANAGED_FINDING_STATUS_LABEL] ?? finding.status}
				</Badge>
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.MANAGED_FINDING_BYLINE(finding.authorName, finding.providerName, formatDateTime(finding.createdAt, { dateStyle: "medium", timeStyle: "short" }))}
			</p>
			<p className="whitespace-pre-wrap text-xs text-stone-700 dark:text-stone-300">{finding.summary}</p>
			{finding.recommendation ? (
				<div className="text-xs">
					<span className="font-medium text-stone-900 dark:text-stone-100">{m.MANAGED_FINDING_RECOMMENDATION_LABEL}: </span>
					<span className="whitespace-pre-wrap text-stone-700 dark:text-stone-300">{finding.recommendation}</span>
				</div>
			) : null}
			{refCount ? (
				<div className="flex flex-wrap gap-2 text-xs">
					{finding.refs.alerts.length ? (
						<Link href="/alerts" className="text-sky-700 hover:underline dark:text-sky-400">
							{m.MANAGED_FINDING_REFS_ALERTS(finding.refs.alerts.length)}
						</Link>
					) : null}
					{/* SHIELD: workspace isolation — cases and analyst findings are Security's pages; they are named here. */}
					{finding.refs.cases.map((id) => (
						<span key={id} className="text-stone-600 dark:text-stone-300">
							{m.MANAGED_FINDING_REF_CASE}
						</span>
					))}
					{finding.refs.analystFindings.length ? (
						<span className="text-stone-600 dark:text-stone-300">{m.MANAGED_FINDING_REFS_ANALYST(finding.refs.analystFindings.length)}</span>
					) : null}
				</div>
			) : null}
			{finding.statusNote ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_FINDING_NOTE_SHOWN(finding.statusNote)}</p>
			) : null}
			{finding.responseNote ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_FINDING_RESPONSE_SHOWN(finding.responseNote)}</p> : null}
			{finding.resolvedAt ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.MANAGED_RESOLVED_IN(m.MANAGED_DURATION((new Date(finding.resolvedAt).getTime() - new Date(finding.createdAt).getTime()) / 60_000))}
				</p>
			) : null}
			{provider && open ? <ProviderResponse finding={finding} onDone={onChanged} /> : null}
			{provider && open && actions?.canPropose ? (
				proposing ? (
					<ProposeActionForm
						findingId={finding.id}
						kinds={actions.kinds}
						onSent={async () => {
							setProposing(false);
							onProposed?.();
							await onChanged();
						}}
					/>
				) : (
					<div>
						<Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setProposing(true)}>
							{m.MANAGED_ACTION_PROPOSE}
						</Button>
					</div>
				)
			) : null}
			{canAct ? (
				<div className="flex flex-wrap items-end gap-2">
					<Input
						value={note}
						maxLength={1000}
						placeholder={m.MANAGED_FINDING_NOTE_PLACEHOLDER}
						onChange={(e) => setNote(e.target.value)}
						className="h-8 min-w-[220px] flex-1 text-xs"
						aria-label={m.MANAGED_FINDING_NOTE_PLACEHOLDER}
					/>
					{finding.status === "open" ? (
						<Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={() => void act("acknowledged")}>
							{m.MANAGED_FINDING_ACKNOWLEDGE}
						</Button>
					) : null}
					{finding.status !== "resolved" ? (
						<Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={() => void act("resolved")}>
							{m.MANAGED_FINDING_RESOLVE}
						</Button>
					) : null}
					{finding.status !== "dismissed" && finding.status !== "resolved" ? (
						<Button size="sm" variant="ghost" className="h-8 text-xs" disabled={busy} onClick={() => void act("dismissed")}>
							{m.MANAGED_FINDING_DISMISS}
						</Button>
					) : null}
					{finding.status === "resolved" || finding.status === "dismissed" ? (
						<Button size="sm" variant="ghost" className="h-8 text-xs" disabled={busy} onClick={() => void act("open")}>
							{m.MANAGED_FINDING_REOPEN}
						</Button>
					) : null}
				</div>
			) : null}
		</li>
	);
}

export default function ProviderFindings() {
	const m = getMessage();
	const params = useSearchParams();
	const highlighted = params?.get("finding") ?? null;
	const [status, setStatus] = useState<string>(ALL);
	const [view, setView] = useState<View | null>(null);
	const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
	const [actionFlags, setActionFlags] = useState<ActionFlags | null>(null);
	const [actionsKey, setActionsKey] = useState(0);

	const load = useCallback(async () => {
		setState("loading");
		try {
			const query = status === ALL ? "" : `?status=${encodeURIComponent(status)}`;
			const response = await fetch(`/api/managed/findings${query}`, { headers: getRequestHeaders({}) });
			const body = (await response.json().catch(() => null)) as { data?: View } | null;
			if (!response.ok || !body?.data) throw new Error(String(response.status));
			setView(body.data);
			setState("ready");
		} catch {
			setState("failed");
		}
	}, [status]);

	// SHIELD: managed tiers — whether this provider may propose actions (Guard and Guard+).
	useEffect(() => {
		if (!view?.canReport) return;
		void (async () => {
			try {
				const response = await fetch("/api/managed/actions?status=pending", { headers: getRequestHeaders({}) });
				const body = (await response.json().catch(() => null)) as { data?: ActionFlags } | null;
				setActionFlags(body?.data ? { canPropose: body.data.canPropose, kinds: body.data.kinds } : null);
			} catch {
				setActionFlags(null);
			}
		})();
	}, [view?.canReport]);

	useEffect(() => {
		void load();
	}, [load]);

	return (
		<div className="flex flex-col gap-4" data-testid="provider-findings">
			<div className="flex flex-wrap items-center gap-2">
				<h3 className="flex items-center gap-1.5 text-sm font-semibold text-stone-900 dark:text-stone-100">
					<MessageSquareWarning className="h-4 w-4" />
					{m.MANAGED_FINDINGS_TITLE}
				</h3>
				<Select value={status} onValueChange={setStatus}>
					<SelectTrigger className="ml-auto h-8 w-[160px] text-xs" aria-label={m.MANAGED_FINDING_STATUS_FILTER}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL} className="text-xs">
							{m.MANAGED_FINDING_STATUS_ALL}
						</SelectItem>
						{(view?.statuses ?? ["open", "acknowledged", "resolved", "dismissed"]).map((s) => (
							<SelectItem key={s} value={s} className="text-xs">
								{m.MANAGED_FINDING_STATUS_LABEL[s as keyof typeof m.MANAGED_FINDING_STATUS_LABEL] ?? s}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_FINDINGS_DESCRIPTION}</p>
			{view?.sort === "due" ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_FINDINGS_SORTED_BY_DUE}</p> : null}

			<ManagedActions highlighted={params?.get("action") ?? null} refreshKey={actionsKey} />

			{view?.canReport ? <ReportForm view={view} onReported={load} /> : null}

			{state === "loading" && !view ? (
				<div className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
					<Loader2 className="h-3.5 w-3.5 animate-spin" />
					{m.MANAGED_FINDINGS_LOADING}
				</div>
			) : state === "failed" && !view ? (
				<div className="flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
					<span>{m.MANAGED_FINDINGS_LOAD_FAILED}</span>
					<Button size="sm" variant="outline" className="h-7" onClick={() => void load()}>
						{m.CONTROLS_RETRY}
					</Button>
				</div>
			) : view && view.findings.length ? (
				<ul className="flex flex-col gap-3">
					{view.findings.map((f) => (
						<FindingCard
							key={f.id}
							finding={f}
							canAct={!view.canReport}
							highlighted={highlighted === f.id}
							onChanged={load}
							provider={view.canReport}
							actions={actionFlags}
							onProposed={() => setActionsKey((k) => k + 1)}
						/>
					))}
				</ul>
			) : view ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">{view.canReport ? m.MANAGED_FINDINGS_NONE_PROVIDER : m.MANAGED_FINDINGS_NONE}</p>
			) : null}
		</div>
	);
}
