"use client";

/**
 * SHIELD: behavior profiles — Security → Rules → Protection settings → RASP →
 * Behavior (?raspTab=behavior&app=). One app's behavior profile: its state
 * (Off / Learning day N of M / Relearning / Enforcing), its settings, the
 * known-bad shapes to review, shapes new since the profile, the profile and
 * deny list, a form to add a shape by hand, and every change with Undo.
 * Every row drills down to the novel_behavior events behind it.
 *
 * Presentation only: the routes check the permission (policies.manage to
 * change) and the environment; each change is a decision of the RASP
 * decision queue, audited and signed into the app's config.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import {
	BEHAVIOR_BLOCKABLE,
	BEHAVIOR_CATEGORIES,
	BEHAVIOR_LIMITS,
	BEHAVIOR_MODES,
	BEHAVIOR_OUTSIDE_REQUESTS,
	BEHAVIOR_WHOLE_APP,
	behaviorEventsHref,
	isPrefixShape,
	type BehaviorBlockable,
	type BehaviorEntryView,
	type BehaviorHistoryItem,
	type BehaviorKey,
	type BehaviorKnownBad,
	type BehaviorMode,
	type BehaviorNovelView,
	type BehaviorProfileResponse,
} from "@/lib/security/rasp/behavior";
import { cn } from "@/lib/utils";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import { BEHAVIOR_PROFILE_API, decideBehavior, undoDecision } from "./behavior-api";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const LINK = "text-xs font-medium text-sky-700 hover:underline dark:text-sky-400";
const BADGE = "inline-flex whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[11px] font-medium";
const NEUTRAL_TONE = "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300";
const WARN_TONE = "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200";
const GOOD_TONE = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300";
const BAD_TONE = "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300";
const SELECT = "h-8 rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const SECTION = "flex flex-col gap-2 border-t border-stone-200 pt-4 dark:border-stone-800";
const ROWS_SHOWN = 300;

type Load = { state: "loading" } | { state: "failed"; err?: string } | { state: "ready"; data: BehaviorProfileResponse };
type Act = (body: Record<string, unknown>) => Promise<void>;

function useBehaviorProfile(app: string) {
	const ping = useRootStore(getPingStatus);
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [tick, setTick] = useState(0);
	useEffect(() => {
		if (ping !== "success" || !app) return;
		const controller = new AbortController();
		setLoad((prev) => (prev.state === "ready" && prev.data.app === app ? prev : { state: "loading" }));
		fetch(`${BEHAVIOR_PROFILE_API}?app=${encodeURIComponent(app)}`, { headers: getRequestHeaders(), cache: "no-store", signal: controller.signal })
			.then(async (response) => {
				const body = (await response.json().catch(() => ({}))) as { data?: BehaviorProfileResponse; err?: string };
				if (!response.ok || !body.data) throw new Error(body.err || String(response.status));
				setLoad({ state: "ready", data: body.data });
			})
			.catch((err: Error) => {
				if (!controller.signal.aborted) setLoad({ state: "failed", err: err.message && !/^\d+$/.test(err.message) ? err.message : undefined });
			});
		return () => controller.abort();
	}, [ping, project?.id, app, tick]);
	return { load, reload: useCallback(() => setTick((n) => n + 1), []) };
}

function routeLabel(route: string) {
	const m = getMessage();
	if (route === BEHAVIOR_WHOLE_APP) return m.RASP_BEHAVIOR_WHOLE_APP;
	if (route === BEHAVIOR_OUTSIDE_REQUESTS) return m.RASP_BEHAVIOR_OUTSIDE_REQUESTS;
	return route;
}

/** A shape, with "starts with" when it ends in `*` (the SDK matches it as a prefix). */
export function ShapeText({ shape }: { shape: string }) {
	const m = getMessage();
	return (
		<span className="inline-flex flex-wrap items-center gap-1">
			{isPrefixShape(shape) ? (
				<span className={cn(BADGE, NEUTRAL_TONE)} title={m.RASP_BEHAVIOR_PREFIX_HINT}>
					{m.RASP_BEHAVIOR_PREFIX_BADGE}
				</span>
			) : null}
			<code className="break-all font-mono text-xs">{isPrefixShape(shape) ? shape.slice(0, -1) : shape}</code>
		</span>
	);
}

function KnownBad({ reason }: { reason: BehaviorKnownBad | null }) {
	const m = getMessage();
	return reason ? <span className={cn(BADGE, BAD_TONE)}>{m.RASP_BEHAVIOR_KNOWN_BAD_LABELS[reason] || reason}</span> : null;
}

function PhaseLine({ data }: { data: BehaviorProfileResponse }) {
	const m = getMessage();
	const p = data.phase;
	const label =
		p.phase === "off"
			? m.RASP_BEHAVIOR_PHASE_OFF
			: p.phase === "learning"
				? m.RASP_BEHAVIOR_PHASE_LEARNING(p.day, p.days)
				: p.phase === "relearning"
					? m.RASP_BEHAVIOR_PHASE_RELEARNING(p.version, p.day, p.days)
					: m.RASP_BEHAVIOR_PHASE_ENFORCING(m.RASP_BEHAVIOR_MODE_LABELS[p.mode]);
	const tone = p.phase === "off" ? NEUTRAL_TONE : p.phase === "enforcing" ? GOOD_TONE : WARN_TONE;
	return (
		<div className="flex flex-col gap-1">
			<div className="flex flex-wrap items-center gap-2">
				<span data-testid="behavior-phase" className={cn(BADGE, tone)}>
					{label}
				</span>
				<span className={MUTED}>{m.RASP_BEHAVIOR_SUMMARY(data.state.profileVersion, data.signedShapes, BEHAVIOR_LIMITS.signedShapes)}</span>
				<span className={MUTED}>{data.state.lastReportAt ? m.RASP_BEHAVIOR_LAST_REPORT(formatDateTime(data.state.lastReportAt)) : m.RASP_BEHAVIOR_NO_REPORT}</span>
			</div>
			<p className={MUTED}>{m.RASP_BEHAVIOR_PHASE_HINTS[p.phase]}</p>
			{data.state.droppedShapes > 0 ? (
				<p role="note" className="text-xs text-amber-700 dark:text-amber-300">
					{m.RASP_BEHAVIOR_DROPPED(data.state.droppedShapes)}
				</p>
			) : null}
		</div>
	);
}

function SettingsForm({ data, act, busy }: { data: BehaviorProfileResponse; act: Act; busy: boolean }) {
	const m = getMessage();
	const [mode, setMode] = useState<BehaviorMode>(data.state.mode);
	const [learningDays, setLearningDays] = useState(String(data.state.learningDays));
	const [relearnDays, setRelearnDays] = useState(String(data.state.relearnDays));
	const [categories, setCategories] = useState<BehaviorBlockable[]>(data.state.blockCategories);
	useEffect(() => {
		setMode(data.state.mode);
		setLearningDays(String(data.state.learningDays));
		setRelearnDays(String(data.state.relearnDays));
		setCategories(data.state.blockCategories);
	}, [data.state.mode, data.state.learningDays, data.state.relearnDays, data.state.blockCategories]);
	const disabled = !data.canManage || busy;
	const settings = () => ({ mode, learningDays: Number(learningDays), relearnDays: Number(relearnDays), blockCategories: categories });
	const learning = data.phase.phase === "learning";
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-end gap-3">
				<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-300">
					{m.RASP_BEHAVIOR_MODE_LABEL}
					<select aria-label={m.RASP_BEHAVIOR_MODE_LABEL} className={SELECT} value={mode} disabled={disabled} onChange={(e) => setMode(e.target.value as BehaviorMode)}>
						{BEHAVIOR_MODES.map((v) => (
							<option key={v} value={v}>
								{m.RASP_BEHAVIOR_MODE_LABELS[v]}
							</option>
						))}
					</select>
				</label>
				<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-300">
					{m.RASP_BEHAVIOR_LEARNING_DAYS}
					<Input aria-label={m.RASP_BEHAVIOR_LEARNING_DAYS} type="number" min={BEHAVIOR_LIMITS.learningDays.min} max={BEHAVIOR_LIMITS.learningDays.max} className="h-8 w-24 text-xs" value={learningDays} disabled={disabled} onChange={(e) => setLearningDays(e.target.value)} />
				</label>
				<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-300">
					{m.RASP_BEHAVIOR_RELEARN_DAYS}
					<Input aria-label={m.RASP_BEHAVIOR_RELEARN_DAYS} type="number" min={BEHAVIOR_LIMITS.relearnDays.min} max={BEHAVIOR_LIMITS.relearnDays.max} className="h-8 w-24 text-xs" value={relearnDays} disabled={disabled} onChange={(e) => setRelearnDays(e.target.value)} />
				</label>
			</div>
			<p className={MUTED}>{m.RASP_BEHAVIOR_MODE_HINTS[mode]}</p>
			<fieldset className="flex flex-col gap-1" disabled={disabled}>
				<legend className="text-xs text-stone-700 dark:text-stone-300">{m.RASP_BEHAVIOR_BLOCK_CATEGORIES}</legend>
				<div className="flex flex-wrap gap-3">
					{BEHAVIOR_BLOCKABLE.map((c) => (
						<label key={c} className="flex items-center gap-1.5 text-xs text-stone-800 dark:text-stone-200">
							<input type="checkbox" checked={categories.includes(c)} onChange={(e) => setCategories((prev) => (e.target.checked ? [...prev, c] : prev.filter((x) => x !== c)))} />
							{m.RASP_BEHAVIOR_CATEGORY_LABELS[c]}
						</label>
					))}
				</div>
				<p className={MUTED}>{m.RASP_BEHAVIOR_SQL_NEVER_BLOCKS}</p>
			</fieldset>
			<div className="flex flex-wrap gap-2">
				<Button size="sm" disabled={disabled} onClick={() => void act({ op: "settings", settings: settings() })}>
					{m.RASP_BEHAVIOR_SAVE}
				</Button>
				{data.phase.phase === "off" ? (
					<Button size="sm" variant="outline" disabled={disabled} onClick={() => void act({ op: "start", settings: { ...settings(), mode: mode === "off" ? "monitor" : mode } })}>
						{m.RASP_BEHAVIOR_START}
					</Button>
				) : null}
				{data.phase.phase !== "off" && (data.state.profileBuiltAt || learning) ? (
					<Button
						size="sm"
						variant="outline"
						disabled={disabled}
						onClick={() => {
							if (window.confirm(m.RASP_BEHAVIOR_RESET_CONFIRM)) void act({ op: "reset" });
						}}
					>
						{m.RASP_BEHAVIOR_RESET}
					</Button>
				) : null}
			</div>
		</div>
	);
}

const keyBody = (k: BehaviorKey) => ({ route: k.route, category: k.category, shape: k.shape });

function ShapeActions({ app, item, act, canAct, entryId, status }: { app: string; item: BehaviorKey; act: Act; canAct: boolean; entryId?: string; status?: string }) {
	const m = getMessage();
	return (
		<div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
			<Link className={LINK} href={behaviorEventsHref(app, item)}>
				{m.RASP_BEHAVIOR_EVENTS}
			</Link>
			{status !== "allowed" ? (
				<Button size="sm" variant="outline" disabled={!canAct} onClick={() => void act({ op: "approve", ...keyBody(item) })}>
					{m.RASP_BEHAVIOR_APPROVE}
				</Button>
			) : null}
			{status !== "denied" && item.category !== "sql" ? (
				<Button size="sm" variant="outline" disabled={!canAct} onClick={() => void act({ op: "deny", ...keyBody(item) })}>
					{m.RASP_BEHAVIOR_DENY}
				</Button>
			) : null}
			{entryId ? (
				<Button size="sm" variant="ghost" disabled={!canAct} onClick={() => void act({ op: "remove", entryId })}>
					{m.RASP_BEHAVIOR_REMOVE}
				</Button>
			) : null}
		</div>
	);
}

function Seen({ value }: { value: string | null }) {
	const m = getMessage();
	return <span className="whitespace-nowrap text-xs tabular-nums">{value ? formatDateTime(value) : m.RASP_BEHAVIOR_NEVER_SEEN}</span>;
}

function EntryTable({ app, rows, act, canAct, showStatus }: { app: string; rows: (BehaviorEntryView | BehaviorNovelView)[]; act: Act; canAct: boolean; showStatus: boolean }) {
	const m = getMessage();
	const shown = rows.slice(0, ROWS_SHOWN);
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>{m.RASP_BEHAVIOR_COL_CATEGORY}</TableHead>
						<TableHead>{m.RASP_BEHAVIOR_COL_ROUTE}</TableHead>
						<TableHead>{m.RASP_BEHAVIOR_COL_SHAPE}</TableHead>
						{showStatus ? <TableHead>{m.RASP_BEHAVIOR_COL_STATUS}</TableHead> : null}
						<TableHead>{m.RASP_BEHAVIOR_COL_SOURCE}</TableHead>
						<TableHead className="text-right">{m.RASP_BEHAVIOR_COL_COUNT}</TableHead>
						<TableHead>{m.RASP_BEHAVIOR_COL_FIRST_SEEN}</TableHead>
						<TableHead>{m.RASP_BEHAVIOR_COL_LAST_SEEN}</TableHead>
						<TableHead className="text-right">
							<span className="sr-only">{m.RASP_BEHAVIOR_COL_ACTIONS}</span>
						</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{shown.map((r) => {
						const entry = "id" in r ? r : null;
						return (
							<TableRow key={entry ? entry.id : `${r.route}\u0000${r.category}\u0000${r.shape}`}>
								<TableCell className="text-xs">{m.RASP_BEHAVIOR_CATEGORY_LABELS[r.category] || r.category}</TableCell>
								<TableCell className="max-w-[14rem] break-all font-mono text-xs">{routeLabel(r.route)}</TableCell>
								<TableCell className="max-w-[22rem]">
									<div className="flex flex-col gap-1">
										<ShapeText shape={r.shape} />
										<KnownBad reason={r.knownBad} />
									</div>
								</TableCell>
								{showStatus && entry ? (
									<TableCell>
										<span className={cn(BADGE, entry.status === "denied" ? BAD_TONE : entry.status === "review" ? WARN_TONE : GOOD_TONE)}>{m.RASP_BEHAVIOR_STATUS_LABELS[entry.status]}</span>
									</TableCell>
								) : null}
								<TableCell className="text-xs">{entry ? m.RASP_BEHAVIOR_SOURCE_LABEL(entry.source, entry.sourceVersion) : (r as BehaviorNovelView).firstVersion || "—"}</TableCell>
								<TableCell className="text-right text-xs tabular-nums">{r.count.toLocaleString()}</TableCell>
								<TableCell>
									<Seen value={r.firstSeen} />
								</TableCell>
								<TableCell>
									<Seen value={r.lastSeen} />
								</TableCell>
								<TableCell>
									<ShapeActions app={app} item={r} act={act} canAct={canAct} entryId={entry?.id} status={entry?.status} />
								</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
			{rows.length > ROWS_SHOWN ? <p className={cn(MUTED, "p-2")}>{m.RASP_BEHAVIOR_ROWS_TRUNCATED(ROWS_SHOWN)}</p> : null}
		</div>
	);
}

function ManualForm({ act, canAct }: { act: Act; canAct: boolean }) {
	const m = getMessage();
	const [category, setCategory] = useState<string>("process");
	const [route, setRoute] = useState(BEHAVIOR_WHOLE_APP);
	const [shape, setShape] = useState("");
	const [list, setList] = useState<"profile" | "deny">("profile");
	return (
		<div className="flex flex-wrap items-end gap-2">
			<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-300">
				{m.RASP_BEHAVIOR_MANUAL_CATEGORY}
				<select aria-label={m.RASP_BEHAVIOR_MANUAL_CATEGORY} className={SELECT} value={category} disabled={!canAct} onChange={(e) => setCategory(e.target.value)}>
					{BEHAVIOR_CATEGORIES.map((c) => (
						<option key={c} value={c}>
							{m.RASP_BEHAVIOR_CATEGORY_LABELS[c]}
						</option>
					))}
				</select>
			</label>
			<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-300">
				{m.RASP_BEHAVIOR_MANUAL_ROUTE}
				<Input aria-label={m.RASP_BEHAVIOR_MANUAL_ROUTE} className="h-8 w-48 text-xs" value={route} disabled={!canAct || list === "deny"} onChange={(e) => setRoute(e.target.value)} />
			</label>
			<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-300">
				{m.RASP_BEHAVIOR_MANUAL_SHAPE}
				<Input aria-label={m.RASP_BEHAVIOR_MANUAL_SHAPE} className="h-8 w-64 font-mono text-xs" maxLength={BEHAVIOR_LIMITS.shapeLength} value={shape} disabled={!canAct} onChange={(e) => setShape(e.target.value)} />
			</label>
			<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-300">
				{m.RASP_BEHAVIOR_MANUAL_LIST}
				<select aria-label={m.RASP_BEHAVIOR_MANUAL_LIST} className={SELECT} value={list} disabled={!canAct} onChange={(e) => setList(e.target.value === "deny" ? "deny" : "profile")}>
					{(["profile", "deny"] as const).map((l) => (
						<option key={l} value={l}>
							{m.RASP_BEHAVIOR_MANUAL_LIST_LABELS[l]}
						</option>
					))}
				</select>
			</label>
			<Button
				size="sm"
				disabled={!canAct || !shape.trim()}
				onClick={() =>
					void act({ op: "manual", category, route: list === "deny" ? BEHAVIOR_WHOLE_APP : route.trim() || BEHAVIOR_WHOLE_APP, shape: shape.trim(), list }).then(() => setShape(""))
				}
			>
				{m.RASP_BEHAVIOR_MANUAL_ADD}
			</Button>
		</div>
	);
}

function historyDetail(h: BehaviorHistoryItem): string {
	const m = getMessage();
	if (h.op === "learn" || h.op === "relearn") {
		const counts = m.RASP_BEHAVIOR_HISTORY_LEARNED(h.count ?? 0, h.review ?? 0, h.truncated ?? 0);
		return h.version && h.op === "relearn" ? `${m.RASP_BEHAVIOR_HISTORY_VERSION(h.version)}: ${counts}` : counts;
	}
	if (h.op === "reset" && h.count !== null) return m.RASP_BEHAVIOR_HISTORY_RESET(h.count);
	if (h.key) return `${m.RASP_BEHAVIOR_CATEGORY_LABELS[h.key.category] || h.key.category} · ${routeLabel(h.key.route)} · ${h.key.shape}`;
	return "";
}

function History({ items, canAct, onUndo }: { items: BehaviorHistoryItem[]; canAct: boolean; onUndo: (id: string) => void }) {
	const m = getMessage();
	if (!items.length) return <p className={MUTED}>{m.RASP_BEHAVIOR_HISTORY_EMPTY}</p>;
	return (
		<ul className="flex flex-col divide-y divide-stone-200 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
			{items.map((h) => (
				<li key={h.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.RASP_BEHAVIOR_HISTORY_OP_LABELS[h.op] || h.op}</span>
					<span className="break-all font-mono text-xs text-stone-600 dark:text-stone-300">{historyDetail(h)}</span>
					<span className={MUTED}>
						{h.decidedBy || m.RASP_BEHAVIOR_BY_JOB}, {formatDateTime(h.decidedAt)}
					</span>
					<Button size="sm" variant="ghost" className="ml-auto" disabled={!canAct} onClick={() => onUndo(h.id)}>
						{m.RASP_BEHAVIOR_UNDO}
					</Button>
				</li>
			))}
		</ul>
	);
}

export default function BehaviorProfilePanel({ app }: { app: string }) {
	const m = getMessage();
	const { load, reload } = useBehaviorProfile(app);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
	const [filter, setFilter] = useState("");
	const [category, setCategory] = useState("");
	const data = load.state === "ready" ? load.data : null;

	const run = useCallback(
		async (call: () => Promise<{ ok: boolean; err?: string }>) => {
			setBusy(true);
			setNotice(null);
			const result = await call();
			setBusy(false);
			setNotice(result.ok ? { ok: true, text: m.RASP_BEHAVIOR_SAVED } : { ok: false, text: result.err || m.RASP_BEHAVIOR_DECIDE_FAILED });
			if (result.ok) reload();
		},
		[m, reload]
	);
	const act: Act = useCallback((body) => run(() => decideBehavior({ app, ...body })), [app, run]);

	const lists = useMemo(() => {
		const q = filter.trim().toLowerCase();
		const match = (r: BehaviorKey) => (!category || r.category === category) && (!q || r.shape.toLowerCase().includes(q) || r.route.toLowerCase().includes(q));
		const entries = data?.entries ?? [];
		return {
			review: entries.filter((e) => e.status === "review"),
			profile: entries.filter((e) => e.status !== "review" && match(e)),
			novel: (data?.novel ?? []).filter(match),
		};
	}, [data, filter, category]);

	if (!app) return <p className="rounded-md border border-dashed border-stone-300 p-4 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.RASP_BEHAVIOR_CHOOSE_APP}</p>;
	if (load.state === "loading") return <p className={MUTED}>{m.RASP_BEHAVIOR_LOADING}</p>;
	if (load.state === "failed" || !data)
		return (
			<div className="flex items-center gap-3">
				<p className="text-sm text-red-600 dark:text-red-400">{(load.state === "failed" && load.err) || m.RASP_BEHAVIOR_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" onClick={reload}>
					{m.RASP_BEHAVIOR_RETRY}
				</Button>
			</div>
		);

	const canAct = data.canManage && !busy;
	const learning = data.phase.phase === "learning";
	return (
		<div className="flex w-full flex-col gap-4" data-testid="behavior-profile">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="flex flex-col gap-1">
					<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.RASP_BEHAVIOR_TITLE}</h3>
					<p className={cn(MUTED, "max-w-3xl")}>{m.RASP_BEHAVIOR_HINT}</p>
				</div>
				<Button size="sm" variant="outline" onClick={reload} disabled={busy}>
					<RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />
					{m.COMMAND_VIEW_REFRESH}
				</Button>
			</div>
			<PhaseLine data={data} />
			{!data.canManage ? <p className="text-xs text-stone-600 dark:text-stone-300">{m.RASP_BEHAVIOR_CANNOT_MANAGE}</p> : null}
			{notice ? (
				<p role={notice.ok ? "status" : "alert"} className={cn("text-xs", notice.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-600 dark:text-red-400")}>
					{notice.text}
				</p>
			) : null}
			<SettingsForm data={data} act={act} busy={busy} />

			{data.phase.phase !== "off" || lists.review.length ? (
				<section className={SECTION} aria-labelledby="behavior-review">
					<h4 id="behavior-review" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
						{m.RASP_BEHAVIOR_REVIEW_TITLE} {lists.review.length ? <span className={cn(BADGE, WARN_TONE)}>{lists.review.length}</span> : null}
					</h4>
					<p className={MUTED}>{m.RASP_BEHAVIOR_REVIEW_HINT}</p>
					{lists.review.length ? <EntryTable app={app} rows={lists.review} act={act} canAct={canAct} showStatus={false} /> : <p className={MUTED}>{m.RASP_BEHAVIOR_REVIEW_EMPTY}</p>}
				</section>
			) : null}

			<div className="flex flex-wrap items-center gap-2 border-t border-stone-200 pt-4 dark:border-stone-800">
				<Input aria-label={m.RASP_BEHAVIOR_FILTER} placeholder={m.RASP_BEHAVIOR_FILTER} className="h-8 max-w-xs text-xs" value={filter} onChange={(e) => setFilter(e.target.value)} />
				<select aria-label={m.RASP_BEHAVIOR_ALL_CATEGORIES} className={SELECT} value={category} onChange={(e) => setCategory(e.target.value)}>
					<option value="">{m.RASP_BEHAVIOR_ALL_CATEGORIES}</option>
					{BEHAVIOR_CATEGORIES.map((c) => (
						<option key={c} value={c}>
							{m.RASP_BEHAVIOR_CATEGORY_LABELS[c]}
						</option>
					))}
				</select>
			</div>

			<section className="flex flex-col gap-2" aria-labelledby="behavior-novel">
				<h4 id="behavior-novel" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
					{learning ? m.RASP_BEHAVIOR_NOVEL_TITLE_LEARNING : m.RASP_BEHAVIOR_NOVEL_TITLE}
				</h4>
				<p className={MUTED}>{learning ? m.RASP_BEHAVIOR_NOVEL_HINT_LEARNING : m.RASP_BEHAVIOR_NOVEL_HINT}</p>
				{lists.novel.length ? <EntryTable app={app} rows={lists.novel} act={act} canAct={canAct} showStatus={false} /> : <p className={MUTED}>{m.RASP_BEHAVIOR_NOVEL_EMPTY}</p>}
				{data.novelTruncated ? <p className={MUTED}>{m.RASP_BEHAVIOR_NOVEL_TRUNCATED(data.novel.length)}</p> : null}
			</section>

			<section className={SECTION} aria-labelledby="behavior-profile-list">
				<h4 id="behavior-profile-list" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
					{m.RASP_BEHAVIOR_PROFILE_TITLE}
				</h4>
				<p className={MUTED}>{m.RASP_BEHAVIOR_PROFILE_HINT}</p>
				{lists.profile.length ? <EntryTable app={app} rows={lists.profile} act={act} canAct={canAct} showStatus /> : <p className={MUTED}>{m.RASP_BEHAVIOR_PROFILE_EMPTY}</p>}
			</section>

			<section className={SECTION} aria-labelledby="behavior-manual">
				<h4 id="behavior-manual" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
					{m.RASP_BEHAVIOR_MANUAL_TITLE}
				</h4>
				<p className={MUTED}>{m.RASP_BEHAVIOR_MANUAL_HINT}</p>
				<ManualForm act={act} canAct={canAct} />
			</section>

			<section className={SECTION} aria-labelledby="behavior-history">
				<h4 id="behavior-history" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
					{m.RASP_BEHAVIOR_HISTORY_TITLE}
				</h4>
				<p className={MUTED}>{m.RASP_BEHAVIOR_HISTORY_HINT}</p>
				<History items={data.history} canAct={canAct} onUndo={(id) => void run(() => undoDecision(id))} />
			</section>
		</div>
	);
}
