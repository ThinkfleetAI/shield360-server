"use client";

/**
 * SHIELD: Telemetry → Uptime: HTTP(S) checks of the project's apps, run from
 * Shield360's servers every 1, 5 or 15 minutes, with uptime over a day and a
 * month, response times, recent checks and certificate expiry. A monitor
 * that fails its checks raises an uptime.down alert, which can open an
 * incident (Alerts → On-call).
 */

import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Globe, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Area, CartesianGrid, ComposedChart, Bar, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import { alertsApi, Empty, Failed, Field, Forbidden, Loading, ReadOnlyNote, SELECT_CLASSES, useAlertsData } from "@/components/(playground)/alerts/parts";
// SHIELD: multi-step synthetics — the steps and secrets editors.
import { blankStep, draftOf, SecretsEditor, secretsBody, StepsEditor, stepsBody, type SecretsDraft, type StepDraft } from "./step-editor";
import { UPTIME_INTERVALS, UPTIME_RANGES, type UptimeDetailView, type UptimeListView, type UptimeMonitorView, type UptimeRange } from "@/lib/uptime/shared";

const TONE = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300";
const STATUS_DOT: Record<string, string> = { up: "bg-emerald-500", down: "bg-red-500", unknown: "bg-stone-400" };

export const percent = (value: number | null) => (value === null ? "—" : `${(value * 100).toLocaleString("en-US", { maximumFractionDigits: value >= 0.9995 ? 1 : 2 })}%`);

type Form = {
	name: string;
	service: string;
	url: string;
	method: "GET" | "HEAD";
	expectedStatus: string;
	keyword: string;
	intervalMinutes: number;
	timeoutSeconds: number;
	failAfter: number;
	severity: "info" | "warning" | "critical";
	checkTls: boolean;
	tlsWarnDays: number;
	enabled: boolean;
	kind: "http" | "multistep";
	steps: StepDraft[];
	secrets: SecretsDraft;
};

const blank = (): Form => ({
	name: "",
	service: "",
	url: "https://",
	method: "GET",
	expectedStatus: "200-299",
	keyword: "",
	intervalMinutes: 5,
	timeoutSeconds: 10,
	failAfter: 2,
	severity: "critical",
	checkTls: true,
	tlsWarnDays: 14,
	enabled: true,
	kind: "http",
	steps: [blankStep(1)],
	secrets: { saved: [], removed: [], added: [] },
});

const formOf = (m: UptimeMonitorView): Form => ({
	...m,
	keyword: m.keyword || "",
	steps: m.steps?.length ? m.steps.map(draftOf) : [blankStep(1)],
	secrets: { saved: m.secretNames, removed: [], added: [] },
});

function MonitorDialog({ initial, onClose, onSaved }: { initial: UptimeMonitorView | null; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState<Form>(initial ? formOf(initial) : blank());
	const [saving, setSaving] = useState(false);
	const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
	const save = async () => {
		setSaving(true);
		try {
			const { steps: drafts, secrets, ...rest } = form;
			let extra: Record<string, unknown> = {};
			if (form.kind === "multistep") {
				const built = stepsBody(drafts);
				if (built.bad !== null) {
					toast.error(m.UPTIME_STEP_LINE_INVALID(built.bad));
					return;
				}
				extra = { steps: built.steps, secrets: secretsBody(secrets) };
			}
			const body = JSON.stringify({ ...rest, ...extra, keyword: form.keyword.trim() || null });
			if (initial) await alertsApi(`/api/telemetry/uptime/${encodeURIComponent(initial.id)}`, { method: "PATCH", body });
			else await alertsApi("/api/telemetry/uptime", { method: "POST", body });
			toast.success(m.UPTIME_SAVED);
			onSaved();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setSaving(false);
		}
	};
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className={`max-h-[90vh] overflow-y-auto ${form.kind === "multistep" ? "sm:max-w-3xl" : "sm:max-w-xl"}`}>
				<DialogHeader>
					<DialogTitle>{initial ? m.UPTIME_EDIT : m.UPTIME_NEW}</DialogTitle>
					<DialogDescription>{m.UPTIME_FORM_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.UPTIME_FIELD_NAME}>
							<Input value={form.name} maxLength={120} onChange={(e) => set("name", e.target.value)} />
						</Field>
						<Field label={m.UPTIME_FIELD_SERVICE} help={m.UPTIME_FIELD_SERVICE_HELP}>
							<Input value={form.service} maxLength={200} onChange={(e) => set("service", e.target.value)} />
						</Field>
					</div>
					<Field label={m.UPTIME_KIND_LABEL} help={form.kind === "multistep" ? m.UPTIME_KIND_MULTISTEP_HELP : undefined}>
						<select className={SELECT_CLASSES} value={form.kind} onChange={(e) => set("kind", e.target.value as Form["kind"])}>
							<option value="http">{m.UPTIME_KIND_HTTP}</option>
							<option value="multistep">{m.UPTIME_KIND_MULTISTEP}</option>
						</select>
					</Field>
					{form.kind === "multistep" ? (
						<>
							<StepsEditor steps={form.steps} onChange={(steps) => set("steps", steps)} />
							<SecretsEditor secrets={form.secrets} onChange={(secrets) => set("secrets", secrets)} />
							<Field label={m.UPTIME_FIELD_INTERVAL}>
								<select className={SELECT_CLASSES} value={form.intervalMinutes} onChange={(e) => set("intervalMinutes", Number(e.target.value))}>
									{UPTIME_INTERVALS.map((i) => (
										<option key={i} value={i}>
											{m.UPTIME_EVERY_MINUTES(i)}
										</option>
									))}
								</select>
							</Field>
						</>
					) : (
						<>
					<Field label={m.UPTIME_FIELD_URL} help={m.UPTIME_FIELD_URL_HELP}>
						<Input value={form.url} maxLength={2048} onChange={(e) => set("url", e.target.value)} />
					</Field>
					<div className="grid gap-3 sm:grid-cols-3">
						<Field label={m.UPTIME_FIELD_METHOD}>
							<select className={SELECT_CLASSES} value={form.method} onChange={(e) => set("method", e.target.value as Form["method"])}>
								<option value="GET">GET</option>
								<option value="HEAD">HEAD</option>
							</select>
						</Field>
						<Field label={m.UPTIME_FIELD_INTERVAL}>
							<select className={SELECT_CLASSES} value={form.intervalMinutes} onChange={(e) => set("intervalMinutes", Number(e.target.value))}>
								{UPTIME_INTERVALS.map((i) => (
									<option key={i} value={i}>
										{m.UPTIME_EVERY_MINUTES(i)}
									</option>
								))}
							</select>
						</Field>
						<Field label={m.UPTIME_FIELD_TIMEOUT}>
							<Input type="number" min={1} max={30} value={form.timeoutSeconds} onChange={(e) => set("timeoutSeconds", Number(e.target.value))} />
						</Field>
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.UPTIME_FIELD_STATUS} help={m.UPTIME_FIELD_STATUS_HELP}>
							<Input value={form.expectedStatus} maxLength={100} onChange={(e) => set("expectedStatus", e.target.value)} />
						</Field>
						<Field label={m.UPTIME_FIELD_KEYWORD} help={m.UPTIME_FIELD_KEYWORD_HELP}>
							<Input value={form.keyword} maxLength={200} disabled={form.method === "HEAD"} onChange={(e) => set("keyword", e.target.value)} />
						</Field>
					</div>
						</>
					)}
					<div className="grid gap-3 sm:grid-cols-3">
						<Field label={m.UPTIME_FIELD_FAIL_AFTER} help={m.UPTIME_FIELD_FAIL_AFTER_HELP}>
							<Input type="number" min={1} max={10} value={form.failAfter} onChange={(e) => set("failAfter", Number(e.target.value))} />
						</Field>
						<Field label={m.UPTIME_FIELD_SEVERITY}>
							<select className={SELECT_CLASSES} value={form.severity} onChange={(e) => set("severity", e.target.value as Form["severity"])}>
								<option value="info">{m.ALERT_SEVERITY_INFO}</option>
								<option value="warning">{m.ALERT_SEVERITY_WARNING}</option>
								<option value="critical">{m.ALERT_SEVERITY_CRITICAL}</option>
							</select>
						</Field>
						<Field label={m.UPTIME_FIELD_TLS_DAYS}>
							<Input type="number" min={1} max={90} value={form.tlsWarnDays} disabled={!form.checkTls} onChange={(e) => set("tlsWarnDays", Number(e.target.value))} />
						</Field>
					</div>
					<div className="flex flex-wrap gap-4">
						<label className="flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
							<Switch checked={form.checkTls} onCheckedChange={(v) => set("checkTls", v)} />
							{m.UPTIME_FIELD_CHECK_TLS}
						</label>
						<label className="flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
							<Switch checked={form.enabled} onCheckedChange={(v) => set("enabled", v)} />
							{m.UPTIME_FIELD_ENABLED}
						</label>
					</div>
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.ALERTS_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !form.name.trim() || (form.kind === "http" && !form.url.trim())}>
						{m.ALERTS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function MonitorDetail({ id, canManage, onEdit, onDeleted }: { id: string; canManage: boolean; onEdit: (m: UptimeMonitorView) => void; onDeleted: () => void }) {
	const m = getMessage();
	const [range, setRange] = useState<UptimeRange>("24h");
	const [load, reload] = useAlertsData<UptimeDetailView>(`/api/telemetry/uptime/${encodeURIComponent(id)}?range=${range}`);
	const data = useMemo(
		() =>
			load.state === "ready"
				? load.data.points.map((p) => ({
						at: formatDateTime(p.at, range === "30d" ? { dateStyle: "medium" } : { dateStyle: "short", timeStyle: "short" }),
						avgMs: p.avgMs,
						failures: p.failures,
					}))
				: [],
		[load, range]
	);
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const d = load.data;
	const remove = async () => {
		if (!window.confirm(m.UPTIME_CONFIRM_DELETE)) return;
		try {
			await alertsApi(`/api/telemetry/uptime/${encodeURIComponent(d.id)}`, { method: "DELETE" });
			onDeleted();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		}
	};
	return (
		<div className="space-y-4 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0">
					<h2 className="font-semibold text-stone-900 dark:text-stone-100">{d.name}</h2>
					<p className="truncate text-xs text-stone-500 dark:text-stone-400">
						{d.kind === "multistep" ? `${m.UPTIME_MULTISTEP_BADGE(d.steps?.length ?? 0)} · ${d.url}` : `${d.method} ${d.url}`}
					</p>
					<p className="text-xs text-stone-400 dark:text-stone-500">{m.UPTIME_LOCATION_NOTE}</p>
				</div>
				<div className="flex items-center gap-1">
					<div className="flex gap-1" role="tablist" aria-label={m.UPTIME_RANGE_LABEL}>
						{UPTIME_RANGES.map((r) => (
							<button
								key={r}
								role="tab"
								aria-selected={range === r}
								onClick={() => setRange(r)}
								className={`rounded-md border px-2 py-1 text-xs ${range === r ? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900" : "border-stone-200 text-stone-600 dark:border-stone-800 dark:text-stone-300"}`}
							>
								{m.UPTIME_RANGE_LABELS[r]}
							</button>
						))}
					</div>
					{canManage ? (
						<>
							<Button size="sm" variant="ghost" aria-label={m.UPTIME_EDIT} onClick={() => onEdit(d)}>
								<Pencil className="h-4 w-4" aria-hidden />
							</Button>
							<Button size="sm" variant="ghost" aria-label={m.ONCALL_DELETE} onClick={remove}>
								<Trash2 className="h-4 w-4" aria-hidden />
							</Button>
						</>
					) : null}
				</div>
			</div>
			<dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
				<div>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.UPTIME_STAT_UPTIME(m.UPTIME_RANGE_LABELS[range])}</dt>
					<dd className="font-semibold text-stone-900 dark:text-stone-100">{percent(d.uptime)}</dd>
				</div>
				<div>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.UPTIME_STAT_LAST}</dt>
					<dd className="text-stone-900 dark:text-stone-100">{d.lastResponseMs !== null ? `${d.lastResponseMs} ms` : "—"}</dd>
				</div>
				<div>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.UPTIME_STAT_TLS}</dt>
					<dd className="text-stone-900 dark:text-stone-100">{d.tlsExpiresAt ? formatDateTime(d.tlsExpiresAt, { dateStyle: "medium" }) : "—"}</dd>
				</div>
				<div>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.UPTIME_STAT_DOWN_SINCE}</dt>
					<dd className="text-stone-900 dark:text-stone-100">{d.downSince ? formatDateTime(d.downSince) : "—"}</dd>
				</div>
			</dl>
			{data.length ? (
				<div className="h-56 w-full" aria-label={m.UPTIME_CHART_LABEL}>
					<ResponsiveContainer width="100%" height="100%">
						<ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
							<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
							<XAxis dataKey="at" tick={{ fontSize: 11 }} minTickGap={24} />
							<YAxis yAxisId="ms" tick={{ fontSize: 11 }} width={48} unit=" ms" />
							<YAxis yAxisId="f" orientation="right" tick={{ fontSize: 11 }} width={32} allowDecimals={false} />
							<Tooltip />
							<Area yAxisId="ms" type="monotone" dataKey="avgMs" name={m.UPTIME_SERIES_RESPONSE} stroke="#0ea5e9" fill="#0ea5e9" fillOpacity={0.15} connectNulls />
							<Bar yAxisId="f" dataKey="failures" name={m.UPTIME_SERIES_FAILURES} fill="#ef4444" />
						</ComposedChart>
					</ResponsiveContainer>
				</div>
			) : (
				<Empty>{m.UPTIME_NO_CHECKS}</Empty>
			)}
			<div>
				<h3 className="mb-2 text-sm font-semibold text-stone-900 dark:text-stone-100">{m.UPTIME_RECENT}</h3>
				<ul className="divide-y divide-stone-100 text-sm dark:divide-stone-800">
					{d.recent.map((r) => (
						<li key={r.at} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
							<span className="flex items-center gap-2">
								<span className={`h-2 w-2 rounded-full ${r.ok ? STATUS_DOT.up : STATUS_DOT.down}`} aria-hidden />
								{formatDateTime(r.at)}
							</span>
							<span className="text-xs text-stone-500 dark:text-stone-400">
								{r.statusCode ?? "—"} · {r.responseMs !== null ? `${r.responseMs} ms` : "—"}
								{r.error ? ` · ${r.error}` : ""}
								{r.steps ? ` · ${m.UPTIME_STEP_RESULTS(r.steps.filter((st) => st.ok).length, r.steps.length)}` : ""}
							</span>
							{r.steps && !r.ok ? (
								<ol className="mt-1 w-full space-y-0.5 pl-4 text-xs">
									{r.steps.map((st, k) => (
										<li key={k} className="flex justify-between gap-2">
											<span className={st.ok ? "text-stone-600 dark:text-stone-300" : st.skipped ? "text-stone-400 dark:text-stone-500" : "text-red-600 dark:text-red-400"}>
												{k + 1}. {st.name}
											</span>
											<span className="text-stone-500 dark:text-stone-400">
												{st.skipped
													? m.UPTIME_STEP_SKIPPED
													: `${st.statusCode ?? "—"} · ${st.responseMs !== null ? `${st.responseMs} ms` : "—"}${st.failedAssertion ? ` · ${m.UPTIME_STEP_ASSERTION(st.failedAssertion.index, st.failedAssertion.type)}` : st.error ? ` · ${m.UPTIME_ERRORS[st.error] || st.error}` : ""}`}
											</span>
										</li>
									))}
								</ol>
							) : null}
						</li>
					))}
				</ul>
			</div>
		</div>
	);
}

export default function UptimePage() {
	const m = getMessage();
	const params = useSearchParams();
	const [load, reload] = useAlertsData<UptimeListView>("/api/telemetry/uptime");
	const [selected, setSelected] = useState<string | null>(params.get("monitor"));
	const [dialog, setDialog] = useState<UptimeMonitorView | "new" | null>(null);
	const canManage = load.state === "ready" && load.data.canManage;
	const atLimit = load.state === "ready" && load.data.limit !== null && load.data.used >= load.data.limit;

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_TELEMETRY}
				title={m.UPTIME_TITLE}
				description={m.UPTIME_DESCRIPTION}
				icon={<Globe className="h-4 w-4" />}
				tone={TONE}
				actions={
					canManage ? (
						<Button size="sm" disabled={atLimit} title={atLimit && load.state === "ready" ? m.UPTIME_LIMIT_REACHED(load.data.limit ?? 0) : undefined} onClick={() => setDialog("new")}>
							<Plus className="mr-1 h-4 w-4" aria-hidden />
							{m.UPTIME_NEW}
						</Button>
					) : null
				}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{load.state === "loading" ? <Loading /> : null}
				{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
				{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
				{load.state === "ready" ? (
					<>
						{!canManage ? <ReadOnlyNote /> : null}
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.UPTIME_USAGE(load.data.used, load.data.limit)}</p>
						{!load.data.items.length ? (
							<Empty>{m.UPTIME_EMPTY}</Empty>
						) : (
							<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
								<table className="w-full text-left text-sm">
									<thead className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
										<tr>
											<th className="px-3 py-2 font-medium">{m.UPTIME_COL_MONITOR}</th>
											<th className="px-3 py-2 font-medium">{m.UPTIME_COL_UPTIME_DAY}</th>
											<th className="px-3 py-2 font-medium">{m.UPTIME_COL_UPTIME_MONTH}</th>
											<th className="px-3 py-2 font-medium">{m.UPTIME_COL_RESPONSE}</th>
											<th className="px-3 py-2 font-medium">{m.UPTIME_COL_CHECKED}</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
										{load.data.items.map((mon) => (
											<tr
												key={mon.id}
												tabIndex={0}
												onClick={() => setSelected(mon.id)}
												onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setSelected(mon.id)}
												aria-selected={selected === mon.id}
												className={`cursor-pointer hover:bg-stone-50 focus:bg-stone-50 focus:outline-hidden dark:hover:bg-stone-800/60 dark:focus:bg-stone-800/60 ${selected === mon.id ? "bg-stone-50 dark:bg-stone-800/60" : ""}`}
											>
												<td className="px-3 py-2">
													<div className="flex items-center gap-2">
														<span className={`h-2.5 w-2.5 shrink-0 rounded-full ${mon.enabled ? STATUS_DOT[mon.status] : STATUS_DOT.unknown}`} aria-label={m.UPTIME_STATUS_LABELS[mon.enabled ? mon.status : "paused"]} />
														<div className="min-w-0">
															<p className="truncate font-medium text-stone-900 dark:text-stone-100">{mon.name}</p>
															<p className="truncate text-xs text-stone-500 dark:text-stone-400">{mon.kind === "multistep" ? `${m.UPTIME_MULTISTEP_BADGE(mon.steps?.length ?? 0)} · ${mon.url}` : mon.url}</p>
														</div>
													</div>
												</td>
												<td className="px-3 py-2 text-stone-700 dark:text-stone-300">{percent(mon.uptime24h)}</td>
												<td className="px-3 py-2 text-stone-700 dark:text-stone-300">{percent(mon.uptime30d)}</td>
												<td className="px-3 py-2 text-stone-700 dark:text-stone-300">{mon.lastResponseMs !== null ? `${mon.lastResponseMs} ms` : "—"}</td>
												<td className="whitespace-nowrap px-3 py-2 text-stone-500 dark:text-stone-400">
													{mon.lastCheckedAt ? formatDateTime(mon.lastCheckedAt) : m.UPTIME_NOT_CHECKED}
													{mon.lastError ? <span className="block text-xs text-red-600 dark:text-red-400">{mon.lastError}</span> : null}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
						{selected && load.data.items.some((i) => i.id === selected) ? (
							<MonitorDetail
								key={selected}
								id={selected}
								canManage={canManage}
								onEdit={(mon) => setDialog(mon)}
								onDeleted={() => {
									setSelected(null);
									reload();
								}}
							/>
						) : null}
					</>
				) : null}
			</section>
			{dialog ? (
				<MonitorDialog
					initial={dialog === "new" ? null : dialog}
					onClose={() => setDialog(null)}
					onSaved={() => {
						setDialog(null);
						reload();
					}}
				/>
			) : null}
		</div>
	);
}
