"use client";

/**
 * SHIELD: SOAR playbooks — Security → Respond → Playbooks: the environment's
 * playbooks (none until someone adds one; templates to start from), the
 * organisation's auto-containment setting, and run history with each step's
 * outcome, timing and who approved it. Approvers decide waiting steps here.
 * Presentation only: every route checks again.
 */

import { Fragment, useState } from "react";
import { FlaskConical, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { templateNeeds, withChannels } from "@/lib/security/playbooks/library";
import {
	PLAYBOOKS_API,
	TICKET_CHANNEL_TYPES,
	type PlaybookInput,
	type PlaybookList,
	type PlaybookTemplate,
	type PlaybookView,
	type RunList,
	type RunStatus,
	type RunView,
	type StepRecord,
} from "@/lib/security/playbooks/shared";
import { sendJson, useJson } from "./api";
import BestPractices from "./best-practices";
import PlaybookEditor from "./playbook-editor";
import { Loading, Note, Panel, Pill, Stat, Tabs, TD, TH, when, type Tone } from "./parts";

const RUN_TONE: Record<RunStatus, Tone> = {
	queued: "neutral",
	running: "info",
	waiting_approval: "warning",
	succeeded: "good",
	failed: "danger",
	denied: "danger",
	expired: "neutral",
	cancelled: "neutral",
};

const STEP_TONE: Record<StepRecord["status"], Tone> = {
	pending: "neutral",
	done: "good",
	skipped: "neutral",
	failed: "danger",
	dry_run: "info",
	waiting_approval: "warning",
	approved: "good",
	denied: "danger",
	expired: "neutral",
	stopped: "neutral",
};

const blank = (): PlaybookInput => ({
	name: "",
	description: "",
	enabled: true,
	dryRun: true,
	trigger: { type: "detection", minSeverity: "critical", kinds: [], responseTriggers: [], minConfidence: 50, entityTypes: [], threshold: 70 },
	steps: [{ id: "s1", type: "enrich_intel" }],
	maxRunsPerHour: 20,
	containmentsPerHour: 5,
	templateKey: null,
});

function triggerSummary(p: PlaybookView): string {
	const m = getMessage();
	const t = p.trigger;
	const base = m.PB_TRIGGER_LABELS[t.type];
	if (t.type === "risk_threshold") return m.PB_TRIGGER_RISK_SUMMARY(base, t.threshold);
	if (t.type === "ioc_match") return m.PB_TRIGGER_IOC_SUMMARY(base, t.minConfidence);
	return m.PB_TRIGGER_SEVERITY_SUMMARY(base, m.PB_SEVERITY_LABELS[t.minSeverity]);
}

export function RunDetail({ run, canApprove, onDecided }: { run: RunView; canApprove: boolean; onDecided: () => void }) {
	const m = getMessage();
	const [comment, setComment] = useState("");
	const [busy, setBusy] = useState(false);
	const decide = async (decision: "approve" | "deny") => {
		setBusy(true);
		const r = await sendJson("POST", `${PLAYBOOKS_API}/runs/${encodeURIComponent(run.id)}`, { decision, comment });
		setBusy(false);
		if (!r.ok) return toast.error(r.err);
		toast.success(decision === "approve" ? m.PB_APPROVED : m.PB_DENIED_DONE);
		onDecided();
	};
	const waiting = run.status === "waiting_approval" ? run.steps[run.stepIndex] : null;
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">
				<Pill tone={RUN_TONE[run.status]}>{m.PB_RUN_STATUS_LABELS[run.status]}</Pill>
				{run.dryRun ? <Pill tone="info">{m.PB_DRY_RUN}</Pill> : null}
				<span>{run.subject.title}</span>
				{run.subject.target ? <span className="font-mono text-xs text-tertiary">{run.subject.target}</span> : null}
				<span className="text-xs text-tertiary">{when(run.createdAt)}</span>
			</div>
			{run.context.geo || run.context.intel ? (
				<p className="text-xs text-tertiary">
					{run.context.geo ? m.PB_CONTEXT_GEO(run.context.geo.country, run.context.geo.asn ? `AS${run.context.geo.asn}` : "", run.context.geo.asOrg) : ""}
					{run.context.geo && run.context.intel ? " · " : ""}
					{run.context.intel ? (run.context.intel.matched ? m.PB_DETAIL_INTEL_HIT(run.context.intel.indicators, run.context.intel.confidence) : m.PB_DETAIL_INTEL_MISS) : ""}
				</p>
			) : null}
			<ol className="flex flex-col gap-2">
				{run.steps.map((s, i) => (
					<li key={`${s.id}-${i}`} className="flex flex-col gap-1 rounded-lg bg-bg-secondary px-3 py-2 ring-1 ring-border-secondary">
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-xs font-semibold text-tertiary">{i + 1}</span>
							<span className="text-sm font-medium text-text-primary">{m.PB_STEP_LABELS[s.type]}</span>
							<Pill tone={STEP_TONE[s.status]}>{m.PB_STEP_STATUS_LABELS[s.status]}</Pill>
							{s.durationMs !== undefined ? <span className="text-xs text-tertiary">{m.PB_DURATION(s.durationMs)}</span> : null}
						</div>
						{s.detail ? <p className="text-xs text-text-secondary">{s.detail}</p> : null}
						{s.reason ? <p className="text-xs text-tertiary">{m.PB_REASONS[s.reason] ?? s.reason}</p> : null}
						{s.decidedByEmail || s.decidedByUserId ? (
							<p className="text-xs text-tertiary">{m.PB_DECIDED_BY(s.decidedByEmail ?? s.decidedByUserId ?? "", when(s.decidedAt))}{s.comment ? ` — ${s.comment}` : ""}</p>
						) : null}
					</li>
				))}
			</ol>
			{waiting ? (
				canApprove ? (
					<div className="flex flex-col gap-2 rounded-lg bg-bg-warning-primary p-3">
						<p className="text-sm text-text-primary">{waiting.note || m.PB_APPROVAL_ASK}</p>
						<input className="h-9 rounded-lg bg-bg-primary px-3 text-sm ring-1 ring-border-primary ring-inset" placeholder={m.PB_COMMENT} value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} aria-label={m.PB_COMMENT} />
						<div className="flex gap-2">
							<Button size="sm" color="primary" isLoading={busy} onPress={() => decide("approve")}>
								{m.PB_APPROVE}
							</Button>
							<Button size="sm" color="secondary-destructive" isDisabled={busy} onPress={() => decide("deny")}>
								{m.PB_DENY}
							</Button>
						</div>
					</div>
				) : (
					<Note>{m.PB_APPROVAL_NEEDS_APPROVER}</Note>
				)
			) : null}
		</div>
	);
}

function Runs({ playbookId, status }: { playbookId?: string; status?: RunStatus }) {
	const m = getMessage();
	const q = new URLSearchParams({ ...(playbookId ? { playbookId } : {}), ...(status ? { status } : {}) }).toString();
	const runs = useJson<RunList>(`${PLAYBOOKS_API}/runs${q ? `?${q}` : ""}`);
	const [open, setOpen] = useState<string | null>(null);
	if (runs.loading && !runs.data) return <Loading label={m.PB_LOADING} />;
	if (runs.error) return <Note tone="error">{runs.error}</Note>;
	const items = runs.data?.items ?? [];
	if (!items.length) return <Note>{m.PB_NO_RUNS}</Note>;
	return (
		<div className="overflow-x-auto">
			<table className="w-full min-w-[640px]">
				<thead>
					<tr>
						<th className={TH}>{m.PB_COL_WHEN}</th>
						<th className={TH}>{m.PB_COL_PLAYBOOK}</th>
						<th className={TH}>{m.PB_COL_SUBJECT}</th>
						<th className={TH}>{m.PB_COL_STATUS}</th>
					</tr>
				</thead>
				<tbody>
					{items.map((r) => (
						<Fragment key={r.id}>
							<tr className="cursor-pointer border-t border-border-secondary hover:bg-bg-secondary" onClick={() => setOpen(open === r.id ? null : r.id)}>
								<td className={TD}>{when(r.createdAt)}</td>
								<td className={TD}>{r.playbookName}</td>
								<td className={TD}>{r.subject.title}</td>
								<td className={TD}>
									<span className="flex flex-wrap gap-1">
										<Pill tone={RUN_TONE[r.status]}>{m.PB_RUN_STATUS_LABELS[r.status]}</Pill>
										{r.dryRun ? <Pill tone="info">{m.PB_DRY_RUN}</Pill> : null}
									</span>
								</td>
							</tr>
							{open === r.id ? (
								<tr>
									<td colSpan={4} className="px-3 pb-4">
										<RunDetail run={r} canApprove={!!runs.data?.canApprove} onDecided={runs.reload} />
									</td>
								</tr>
							) : null}
						</Fragment>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function Playbooks() {
	const m = getMessage();
	const list = useJson<PlaybookList>(PLAYBOOKS_API);
	const [tab, setTab] = useState<"playbooks" | "runs">("playbooks");
	// SHIELD: drill-down — the tiles narrow the lists: enabled playbooks, or runs by status.
	const [onlyEnabled, setOnlyEnabled] = useState(false);
	const [runStatus, setRunStatus] = useState<RunStatus | undefined>(undefined);
	const openRuns = (status?: RunStatus) => {
		setRunStatus(status);
		setTab("runs");
	};
	const openPlaybooks = (enabled: boolean) => {
		setOnlyEnabled(enabled);
		setTab("playbooks");
	};
	// SHIELD: best-practice playbooks — `template` set: the editor reviews a library template, and saving adds it through its own route.
	const [editing, setEditing] = useState<{ id: string | null; input: PlaybookInput; template?: PlaybookTemplate } | null>(null);
	const [saving, setSaving] = useState(false);
	const [serverError, setServerError] = useState<string | null>(null);
	const [lastTest, setLastTest] = useState<RunView | null>(null);

	if (list.loading && !list.data) return <Loading label={m.PB_LOADING} />;
	if (list.denied) return <Note>{list.error ?? m.PB_DENIED}</Note>;
	if (list.error && !list.data) return <Note tone="error">{list.error}</Note>;
	const data = list.data;
	if (!data) return null;

	const save = async (input: PlaybookInput) => {
		setSaving(true);
		setServerError(null);
		const template = editing?.template;
		const r = template
			? await sendJson("POST", `${PLAYBOOKS_API}/templates`, { key: template.key, playbook: input })
			: editing?.id
				? await sendJson("PUT", `${PLAYBOOKS_API}/${encodeURIComponent(editing.id)}`, input)
				: await sendJson("POST", PLAYBOOKS_API, input);
		setSaving(false);
		if (!r.ok) {
			// Added already (another tab, a double click): show the list, where its card links to it.
			if (template && r.status === 409 && r.body && typeof r.body.playbookId === "string") {
				toast.error(r.err);
				setEditing(null);
				return list.reload();
			}
			return setServerError(r.err);
		}
		toast.success(template ? m.PB_LIBRARY_ADDED_DONE : m.PB_SAVED);
		setEditing(null);
		list.reload();
	};
	const remove = async (p: PlaybookView) => {
		if (!window.confirm(m.PB_DELETE_CONFIRM(p.name))) return;
		const r = await sendJson("DELETE", `${PLAYBOOKS_API}/${encodeURIComponent(p.id)}`);
		if (!r.ok) return toast.error(r.err);
		toast.success(m.PB_DELETED);
		list.reload();
	};
	const test = async (p: PlaybookView) => {
		const r = await sendJson<RunView>("POST", `${PLAYBOOKS_API}/${encodeURIComponent(p.id)}/test`, {});
		if (!r.ok) return toast.error(r.err);
		setLastTest(r.body);
	};
	const setAuto = async (on: boolean) => {
		const r = await sendJson("PUT", `${PLAYBOOKS_API}/settings`, { allowAutoContain: on });
		if (!r.ok) return toast.error(r.err);
		list.reload();
	};

	const review = (t: PlaybookTemplate) => {
		// Notifications go to the first channel that is on (a ticket to the first webhook or PagerDuty one); the person can change them before adding.
		const on = data.channels.filter((c) => c.enabled);
		const ticket = on.find((c) => (TICKET_CHANNEL_TYPES as readonly string[]).includes(c.type));
		setServerError(null);
		setEditing({ id: null, input: withChannels(t.input, on[0]?.id ?? null, ticket?.id ?? null), template: t });
	};

	if (editing) {
		const t = editing.template;
		const missing = t ? templateNeeds(t, data.readiness, data.channels).some((n) => !n.met) : false;
		return (
			<PlaybookEditor
				key={t?.key ?? editing.id ?? "new"}
				title={t ? m.PB_LIBRARY_REVIEW_TITLE(t.input.name) : undefined}
				intro={
					t ? (
						<div className="flex flex-col gap-2">
							<Note>{m.PB_LIBRARY_REVIEW_HINT}</Note>
							{missing ? <Note>{m.PB_LIBRARY_MISSING_NOTE}</Note> : null}
						</div>
					) : undefined
				}
				initial={editing.input}
				channels={data.channels}
				allowAutoContain={data.settings.allowAutoContain}
				fourEyes={data.settings.fourEyes}
				canApprove={data.canApprove}
				saving={saving}
				serverError={serverError}
				onSave={save}
				onCancel={() => {
					setEditing(null);
					setServerError(null);
				}}
			/>
		);
	}

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-3 md:grid-cols-5">
				<Stat label={m.PB_STAT_PLAYBOOKS} value={data.counts.playbooks} onClick={() => openPlaybooks(false)} active={tab === "playbooks" && !onlyEnabled} />
				<Stat label={m.PB_STAT_ENABLED} value={data.counts.enabled} tone="good" onClick={() => openPlaybooks(true)} active={tab === "playbooks" && onlyEnabled} />
				<Stat label={m.PB_STAT_WAITING} value={data.counts.awaitingApproval} tone={data.counts.awaitingApproval ? "warning" : "neutral"} onClick={() => openRuns("waiting_approval")} active={tab === "runs" && runStatus === "waiting_approval"} />
				<Stat label={m.PB_STAT_RUNS} value={data.counts.runs24h} onClick={() => openRuns()} active={tab === "runs" && !runStatus} />
				<Stat label={m.PB_STAT_FAILED} value={data.counts.failed24h} tone={data.counts.failed24h ? "danger" : "neutral"} onClick={() => openRuns("failed")} active={tab === "runs" && runStatus === "failed"} />
			</div>
			<Tabs
				label={m.PB_NAV}
				value={tab}
				onChange={setTab}
				options={[
					{ id: "playbooks", label: m.PB_TAB_PLAYBOOKS, count: data.items.length },
					{ id: "runs", label: m.PB_TAB_RUNS },
				]}
			/>
			{tab === "runs" ? (
				<Panel title={m.PB_TAB_RUNS}>
					<Runs status={runStatus} />
				</Panel>
			) : (
				<>
					<Panel
						title={m.PB_TAB_PLAYBOOKS}
						actions={
							data.canManage ? (
								<Button size="sm" color="primary" iconLeading={Plus} onPress={() => setEditing({ id: null, input: blank() })}>
									{m.PB_NEW}
								</Button>
							) : null
						}
					>
						{!data.items.length ? (
							<Note>{data.canManage ? m.PB_EMPTY : m.PB_EMPTY_READ_ONLY}</Note>
						) : (
							<div className="overflow-x-auto">
								<table className="w-full min-w-[720px]">
									<thead>
										<tr>
											<th className={TH}>{m.PB_COL_NAME}</th>
											<th className={TH}>{m.PB_COL_TRIGGER}</th>
											<th className={TH}>{m.PB_COL_STEPS}</th>
											<th className={TH}>{m.PB_COL_STATUS}</th>
											<th className={TH}>{m.PB_COL_LAST_RUN}</th>
											<th className={TH}>
												<span className="sr-only">{m.PB_COL_ACTIONS}</span>
											</th>
										</tr>
									</thead>
									<tbody>
										{data.items.filter((p) => !onlyEnabled || p.enabled).map((p) => (
											<tr key={p.id} className="border-t border-border-secondary">
												<td className={TD}>
													<div className="font-medium text-text-primary">{p.name}</div>
													{p.description ? <div className="text-xs text-tertiary">{p.description}</div> : null}
												</td>
												<td className={TD}>{triggerSummary(p)}</td>
												<td className={TD}>{p.steps.map((s) => m.PB_STEP_LABELS[s.type]).join(" → ")}</td>
												<td className={TD}>
													<span className="flex flex-wrap gap-1">
														<Pill tone={p.enabled ? "good" : "neutral"}>{p.enabled ? m.PB_ON : m.PB_OFF}</Pill>
														{p.dryRun ? <Pill tone="info">{m.PB_DRY_RUN}</Pill> : null}
														{p.suppressedRuns ? <Pill tone="warning">{m.PB_SUPPRESSED(p.suppressedRuns)}</Pill> : null}
													</span>
												</td>
												<td className={TD}>{p.lastRunAt ? when(p.lastRunAt) : m.PB_NEVER}</td>
												<td className={TD}>
													{data.canManage ? (
														<span className="flex gap-1">
															<Button size="xs" color="tertiary" iconLeading={FlaskConical} onPress={() => test(p)}>
																{m.PB_TEST}
															</Button>
															<Button size="xs" color="tertiary" iconLeading={Pencil} aria-label={m.PB_EDIT} onPress={() => setEditing({ id: p.id, input: p })} />
															<Button size="xs" color="tertiary-destructive" iconLeading={Trash2} aria-label={m.PB_DELETE} onPress={() => remove(p)} />
														</span>
													) : null}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</Panel>
					<BestPractices data={data} onAdd={review} onOpen={(p) => setEditing({ id: p.id, input: p })} />
					{lastTest ? (
						<Panel title={m.PB_TEST_RESULT} actions={<Button size="xs" color="tertiary" onPress={() => setLastTest(null)}>{m.PB_CLOSE}</Button>}>
							<RunDetail run={lastTest} canApprove={false} onDecided={() => undefined} />
						</Panel>
					) : null}
					<Panel title={m.PB_SETTINGS}>
						<div className="flex flex-col gap-2">
							<label className="flex items-center gap-2 text-sm text-text-secondary">
								<input type="checkbox" checked={data.settings.allowAutoContain} disabled={!data.canApprove || data.settings.fourEyes} onChange={(e) => setAuto(e.target.checked)} />
								{m.PB_ALLOW_AUTO}
							</label>
							<p className="text-xs text-tertiary">{data.settings.fourEyes ? m.PB_AUTO_FOUR_EYES : data.canApprove ? m.PB_ALLOW_AUTO_HINT : m.PB_ALLOW_AUTO_APPROVER}</p>
						</div>
					</Panel>
				</>
			)}
		</div>
	);
}
