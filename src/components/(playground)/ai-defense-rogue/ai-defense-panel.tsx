"use client";

// SHIELD: AI Defense — the AI Defense tab of Security → Rules. One list of
// what needs attention, worst first, each in one plain sentence with one next
// action; the signals that are not reporting, with their fix; how fast
// containment happened; what automatic containment did, with Undo; and the
// settings as a short choice (Monitor / Ask me / Automatic). The routes
// (app/api/ai-defense, app/api/response-rules) authorize and validate; this
// only shows and edits.

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { attentionItems, toneOf, type Item } from "@/lib/platform/rogue/attention";
import {
	AID_LIMITS,
	AID_ROGUE_API,
	CHAIN_ACTIONS,
	CONTAIN_MODES,
	type AiDefenseOverview,
	type AiDefenseSettingsView,
	type ContainMode,
} from "@/lib/platform/rogue/shared";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const TH = "px-3 py-2 text-left text-xs font-medium text-stone-500 dark:text-stone-400";
const TD = "px-3 py-2 align-top text-sm text-stone-700 dark:text-stone-300";
const PILL = "rounded-md px-2 py-0.5 text-xs font-medium";
const TONE = {
	critical: "bg-rose-50 text-rose-700 dark:bg-rose-950 dark:text-rose-300",
	high: "bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-300",
	elevated: "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
	low: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
} as const;
function useSend(onDone: () => void) {
	const { fireRequest, isLoading } = useFetchWrapper<unknown>();
	const send = useCallback(
		(requestType: "POST" | "PUT", url: string, body: unknown, success: string) =>
			fireRequest({
				requestType,
				url,
				body: JSON.stringify(body),
				successCb: () => {
					toast.success(success);
					onDone();
				},
				failureCb: (err?: string) => toast.error(err || getMessage().OPERATION_FAILED),
			}),
		[fireRequest, onDone]
	);
	return { send, busy: isLoading };
}

function ModeChoice({ value, onChange, disabled, label }: { value: ContainMode; onChange: (m: ContainMode) => void; disabled: boolean; label: string }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-1">
			<Label>{label}</Label>
			<div role="radiogroup" aria-label={label} className="flex gap-1 self-start rounded-lg bg-bg-secondary p-1">
				{CONTAIN_MODES.map((mode) => (
					<button key={mode} type="button" role="radio" aria-checked={value === mode} disabled={disabled} onClick={() => onChange(mode)} className={`rounded-md px-3 py-1.5 text-sm font-medium ${value === mode ? "bg-bg-primary text-text-primary shadow-xs" : "text-tertiary hover:text-text-secondary"}`}>
						{m.AIDR_MODE_LABELS[mode]}
					</button>
				))}
			</div>
			<p className={MUTED}>{m.AIDR_MODE_HELP[value]}</p>
		</div>
	);
}

function SettingsCard({ settings, canManage, canContain, onSaved }: { settings: AiDefenseSettingsView; canManage: boolean; canContain: boolean; onSaved: () => void }) {
	const m = getMessage();
	const [draft, setDraft] = useState(settings);
	const [advanced, setAdvanced] = useState(false);
	const [exempt, setExempt] = useState(settings.exemptAgentIds.join(", "));
	useEffect(() => {
		setDraft(settings);
		setExempt(settings.exemptAgentIds.join(", "));
	}, [settings]);
	const { send, busy } = useSend(onSaved);
	const set = <K extends keyof AiDefenseSettingsView>(k: K, v: AiDefenseSettingsView[K]) => setDraft((d) => ({ ...d, [k]: v }));
	const save = () =>
		send(
			"PUT",
			`${AID_ROGUE_API}/settings`,
			{
				agentMode: draft.agentMode,
				agentThreshold: draft.agentThreshold,
				agentKill: draft.agentKill,
				exemptAgentIds: exempt.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean).slice(0, AID_LIMITS.exemptAgents),
				chainMode: draft.chainMode,
				chainThreshold: draft.chainThreshold,
				chainAction: draft.chainAction,
				chainTtlMinutes: draft.chainTtlMinutes,
				maxActionsPerRun: draft.maxActionsPerRun,
			},
			m.AIDR_SETTINGS_SAVED
		);
	const locked = !canManage || busy;
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-base">{m.AIDR_SETTINGS_TITLE}</CardTitle>
				<p className={MUTED}>{m.AIDR_SETTINGS_HELP}</p>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{!canManage ? <p className={MUTED}>{m.AIDR_SETTINGS_READ_ONLY}</p> : null}
				<ModeChoice label={m.AIDR_AGENTS_MODE} value={draft.agentMode} disabled={locked} onChange={(v) => set("agentMode", v)} />
				{draft.agentMode !== "monitor" && !canContain ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.AIDR_NEEDS_KILL_PERMISSION}</p> : null}
				<ModeChoice label={m.AIDR_ATTACKERS_MODE} value={draft.chainMode} disabled={locked} onChange={(v) => set("chainMode", v)} />
				<button type="button" className="self-start text-sm text-tertiary underline" onClick={() => setAdvanced((a) => !a)} aria-expanded={advanced}>
					{advanced ? m.AIDR_HIDE_ADVANCED : m.AIDR_SHOW_ADVANCED}
				</button>
				{advanced ? (
					<div className="grid gap-4 sm:grid-cols-2">
						<div className="flex flex-col gap-1">
							<Label htmlFor="aidr-threshold">{m.AIDR_AGENT_THRESHOLD}</Label>
							<Input id="aidr-threshold" type="number" min={AID_LIMITS.minAgentThreshold} max={AID_LIMITS.maxAgentThreshold} value={draft.agentThreshold} disabled={locked} onChange={(e) => set("agentThreshold", Math.round(Number(e.target.value)))} />
						</div>
						<div className="flex flex-col gap-1">
							<Label htmlFor="aidr-chain-threshold">{m.AIDR_CHAIN_THRESHOLD}</Label>
							<Input id="aidr-chain-threshold" type="number" min={AID_LIMITS.minChainThreshold * 100} max={AID_LIMITS.maxChainThreshold * 100} value={Math.round(draft.chainThreshold * 100)} disabled={locked} onChange={(e) => set("chainThreshold", Number(e.target.value) / 100)} />
						</div>
						<div className="flex flex-col gap-1">
							<Label htmlFor="aidr-action">{m.AIDR_CHAIN_ACTION}</Label>
							<select id="aidr-action" className="flex h-9 w-full rounded-md border border-stone-200 bg-transparent px-3 text-sm dark:border-stone-800" value={draft.chainAction} disabled={locked} onChange={(e) => set("chainAction", e.target.value as AiDefenseSettingsView["chainAction"])}>
								{CHAIN_ACTIONS.map((a) => (
									<option key={a} value={a}>
										{m.RESPONSE_ACTION_LABELS[a]}
									</option>
								))}
							</select>
						</div>
						<div className="flex flex-col gap-1">
							<Label htmlFor="aidr-ttl">{m.AIDR_CHAIN_TTL}</Label>
							<Input id="aidr-ttl" type="number" min={AID_LIMITS.minTtlMinutes} max={AID_LIMITS.maxTtlMinutes} value={draft.chainTtlMinutes} disabled={locked} onChange={(e) => set("chainTtlMinutes", Math.round(Number(e.target.value)))} />
						</div>
						<div className="flex flex-col gap-1">
							<Label htmlFor="aidr-cap">{m.AIDR_CAP}</Label>
							<Input id="aidr-cap" type="number" min={AID_LIMITS.minActions} max={AID_LIMITS.maxActions} value={draft.maxActionsPerRun} disabled={locked} onChange={(e) => set("maxActionsPerRun", Math.round(Number(e.target.value)))} />
						</div>
						<div className="flex items-center justify-between gap-2">
							<Label htmlFor="aidr-kill">{m.AIDR_AGENT_KILL}</Label>
							<Switch id="aidr-kill" checked={draft.agentKill} disabled={locked} onCheckedChange={(v) => set("agentKill", v)} />
						</div>
						<div className="flex flex-col gap-1 sm:col-span-2">
							<Label htmlFor="aidr-exempt">{m.AIDR_EXEMPT}</Label>
							<Input id="aidr-exempt" value={exempt} disabled={locked} onChange={(e) => setExempt(e.target.value)} />
							<p className={MUTED}>{m.AIDR_EXEMPT_HELP}</p>
						</div>
					</div>
				) : null}
				{canManage ? (
					<Button className="self-start" size="sm" disabled={busy} onClick={save}>
						{busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
						{m.AIDR_SAVE}
					</Button>
				) : null}
			</CardContent>
		</Card>
	);
}

function Review({ item, onClose }: { item: Item | null; onClose: () => void }) {
	const m = getMessage();
	return (
		<Sheet open={!!item} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
				{item ? (
					<>
						<SheetHeader>
							<SheetTitle>{item.kind === "agent" ? item.score.agentName : item.chain.actor}</SheetTitle>
							<SheetDescription>{item.sentence}</SheetDescription>
						</SheetHeader>
						<div className="mt-4 space-y-3 text-sm">
							{item.kind === "agent" ? (
								<>
									{!item.score.baselineReady ? <p className={MUTED}>{m.AIDR_NO_BASELINE}</p> : null}
									<ul className="space-y-2">
										{item.score.factors.map((f) => (
											<li key={f.id}>
												<div className="flex justify-between">
													<span>{m.AIDR_FACTOR_LABELS[f.id]}</span>
													<span className="tabular-nums">{m.AIDR_POINTS(f.points, f.max)}</span>
												</div>
												{f.evidence.length ? <p className={MUTED}>{m.AIDR_EVIDENCE(f.evidence.map((e) => `${m.AIDR_EVIDENCE_KINDS[e.kind]} ${e.id.slice(0, 12)}${e.note ? ` (${e.note})` : ""}`).join(", "))}</p> : null}
											</li>
										))}
									</ul>
								</>
							) : (
								<>
									<p>{m.AIDR_CHAIN_STAGES(item.chain.stages.map((s) => m.AIDR_STAGE_LABELS[s]).join(" → "))}</p>
									<ul className="space-y-1">
										{item.chain.reasons.map((r) => (
											<li key={r.code}>{m.AIDR_REASON_LABELS[r.code](r.value)}</li>
										))}
									</ul>
									<p className={MUTED}>{m.AIDR_EVIDENCE(item.chain.evidence.map((e) => `${m.AIDR_SOURCE_LABELS[e.source]} ${e.count}`).join(", "))}</p>
									{item.more ? <p className={MUTED}>{m.AIDR_GROUPED(item.more, item.group)}</p> : null}
								</>
							)}
						</div>
					</>
				) : null}
			</SheetContent>
		</Sheet>
	);
}

export default function AiDefensePanel() {
	const m = getMessage();
	const { data, error, isLoading, fireRequest } = useFetchWrapper<AiDefenseOverview>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: AID_ROGUE_API }), [fireRequest]);
	useEffect(() => {
		load();
	}, [load]);
	const { send, busy } = useSend(load);
	const [review, setReview] = useState<Item | null>(null);
	const items = useMemo(() => (data ? attentionItems(data) : []), [data]);

	if (isLoading && !data) return <Loader2 className="h-5 w-5 animate-spin text-stone-400" aria-label={m.AIDR_LOADING} />;
	if (error && !data) return <p className="text-sm text-rose-600 dark:text-rose-400">{m.AIDR_LOAD_FAILED}</p>;
	if (!data) return null;

	const act = (item: Item) => {
		if (item.next === "review") return setReview(item);
		if (item.kind === "agent") {
			if (item.next === "contain") return send("POST", `${AID_ROGUE_API}/scores/${encodeURIComponent(item.score.agentId)}`, { op: "contain" }, m.AIDR_DONE.contain);
			if (item.next === "mark_normal") return send("POST", `${AID_ROGUE_API}/scores/${encodeURIComponent(item.score.agentId)}`, { op: "mark_normal" }, m.AIDR_DONE.mark_normal);
			if (item.containment && (item.next === "approve" || item.next === "release")) return send("POST", `${AID_ROGUE_API}/containments/${encodeURIComponent(item.containment.id)}`, { op: item.next }, m.AIDR_DONE[item.next]);
		} else {
			if (item.next === "contain") return send("POST", `${AID_ROGUE_API}/chains/${encodeURIComponent(item.chain.id)}`, { op: "contain" }, m.AIDR_DONE.contain);
			if (item.chain.responseActionId && (item.next === "approve" || item.next === "release"))
				return send("POST", `/api/response-rules/actions/${encodeURIComponent(item.chain.responseActionId)}`, { op: item.next === "approve" ? "approve" : "undo" }, m.AIDR_DONE[item.next]);
		}
	};
	const mayAct = (item: Item) => (item.next === "review" ? true : item.kind === "agent" ? data.canContain : data.canManage);
	const automatic = data.containments.filter((c) => c.status !== "monitored").slice(0, 20);
	const blocked = (data.containedChains ?? data.chains).filter((c) => c.responseActionId && c.responseOutcome && c.responseOutcome !== "monitored").slice(0, 20);
	const ttc = data.timeToContain;

	return (
		<div className="flex flex-col gap-4">
			{data.gaps.length ? (
				<div role="status" className="flex flex-col gap-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
					{data.gaps.map((g) => (
						<p key={g} className="flex items-start gap-2">
							<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
							<span>
								<span className="font-medium">{m.AIDR_GAP_LABELS[g]}</span> {m.AIDR_GAP_FIX[g]}
							</span>
						</p>
					))}
				</div>
			) : null}
			{!data.canSeeAgents ? <p className={MUTED}>{m.AIDR_AGENTS_HIDDEN}</p> : null}

			<Card>
				<CardHeader className="flex flex-row items-center justify-between gap-2">
					<CardTitle className="flex items-center gap-2 text-base">
						<ShieldAlert className="h-4 w-4" aria-hidden />
						{m.AIDR_ATTENTION_TITLE}
					</CardTitle>
					<span className={MUTED}>{ttc.count ? m.AIDR_TTC(ttc.medianMs ?? 0, ttc.p95Ms ?? 0, ttc.count) : m.AIDR_TTC_NONE}</span>
				</CardHeader>
				<CardContent>
					{items.length ? (
						<ul className="divide-y divide-stone-200 dark:divide-stone-800">
							{items.map((item) => (
								<li key={item.key} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
									<div className="flex items-start gap-2">
										<span className={`${PILL} ${TONE[toneOf(item.severity)]}`}>{m.AIDR_LEVEL_LABELS[toneOf(item.severity)]}</span>
										<div>
											<p className="text-sm text-stone-800 dark:text-stone-200">{item.sentence}</p>
											{item.kind === "chain" && item.more ? <p className={MUTED}>{m.AIDR_GROUPED(item.more, item.group)}</p> : null}
										</div>
									</div>
									<div className="flex shrink-0 gap-2">
										<Button size="sm" variant={item.next === "contain" || item.next === "approve" ? "default" : "outline"} disabled={busy || !mayAct(item)} onClick={() => act(item)}>
											{m.AIDR_NEXT_LABELS[item.next]}
										</Button>
										{item.next !== "review" ? (
											<Button size="sm" variant="ghost" onClick={() => setReview(item)}>
												{m.AIDR_NEXT_LABELS.review}
											</Button>
										) : null}
									</div>
								</li>
							))}
						</ul>
					) : (
						<p className={MUTED}>{m.AIDR_ATTENTION_EMPTY}</p>
					)}
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle className="text-base">{m.AIDR_AUTOMATIC_TITLE}</CardTitle>
					<p className={MUTED}>{m.AIDR_AUTOMATIC_HELP}</p>
				</CardHeader>
				<CardContent>
					{automatic.length || blocked.length ? (
						<div className="overflow-x-auto">
							<table className="w-full">
								<thead>
									<tr>
										<th className={TH}>{m.AIDR_COL_WHEN}</th>
										<th className={TH}>{m.AIDR_COL_WHAT}</th>
										<th className={TH}>{m.AIDR_COL_STATUS}</th>
										<th className={TH} />
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-200 dark:divide-stone-800">
									{automatic.map((c) => (
										<tr key={c.id}>
											<td className={`${TD} whitespace-nowrap`}>{new Date(c.createdAt).toLocaleString()}</td>
											<td className={TD}>{m.AIDR_CONTAINMENT_ROW(c.agentName, c.score, c.grants, c.dataAuthorizations, c.killed)}</td>
											<td className={TD}>
												<span className={`${PILL} ${TONE[c.status === "contained" ? "critical" : c.status === "pending_approval" || c.status === "held" ? "elevated" : "low"]}`}>{m.AIDR_STATUS_LABELS[c.status]}</span>
												{c.reason ? <span className={`block ${MUTED}`}>{m.AIDR_REASON_TEXT[c.reason] ?? c.reason}</span> : null}
											</td>
											<td className={`${TD} whitespace-nowrap text-right`}>
												{data.canContain && c.status === "contained" ? (
													<Button size="sm" variant="outline" disabled={busy} onClick={() => send("POST", `${AID_ROGUE_API}/containments/${encodeURIComponent(c.id)}`, { op: "release" }, m.AIDR_DONE.release)}>
														{m.AIDR_UNDO}
													</Button>
												) : null}
												{data.canContain && c.status === "pending_approval" ? (
													<>
														<Button size="sm" variant="outline" disabled={busy} onClick={() => send("POST", `${AID_ROGUE_API}/containments/${encodeURIComponent(c.id)}`, { op: "approve" }, m.AIDR_DONE.approve)}>
															{m.AIDR_NEXT_LABELS.approve}
														</Button>
														<Button size="sm" variant="ghost" disabled={busy} onClick={() => send("POST", `${AID_ROGUE_API}/containments/${encodeURIComponent(c.id)}`, { op: "reject" }, m.AIDR_DONE.reject)}>
															{m.AIDR_REJECT}
														</Button>
													</>
												) : null}
											</td>
										</tr>
									))}
									{blocked.map((c) => (
										<tr key={c.id}>
											<td className={`${TD} whitespace-nowrap`}>{new Date(c.lastSeen).toLocaleString()}</td>
											<td className={TD}>{m.AIDR_CHAIN_ROW(c.actor, m.AIDR_STAGE_LABELS[c.stage])}</td>
											<td className={TD}>
												<span className={`${PILL} ${TONE[c.responseOutcome === "blocked" || c.responseOutcome === "challenged" ? "critical" : "low"]}`}>{m.RESPONSE_OUTCOME_LABELS[c.responseOutcome as keyof typeof m.RESPONSE_OUTCOME_LABELS] ?? c.responseOutcome}</span>
											</td>
											<td className={`${TD} whitespace-nowrap text-right`}>
												{data.canManage && (c.responseOutcome === "blocked" || c.responseOutcome === "challenged") && c.responseActionId ? (
													<Button size="sm" variant="outline" disabled={busy} onClick={() => send("POST", `/api/response-rules/actions/${encodeURIComponent(c.responseActionId as string)}`, { op: "undo" }, m.AIDR_DONE.release)}>
														{m.AIDR_UNDO}
													</Button>
												) : null}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					) : (
						<p className={MUTED}>{m.AIDR_AUTOMATIC_EMPTY(data.settings.agentMode === "monitor" && data.settings.chainMode === "monitor")}</p>
					)}
				</CardContent>
			</Card>

			<SettingsCard settings={data.settings} canManage={data.canManage} canContain={data.canContain} onSaved={load} />
			<Review item={review} onClose={() => setReview(null)} />
		</div>
	);
}
