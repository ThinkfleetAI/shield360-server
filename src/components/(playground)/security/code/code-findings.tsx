"use client";

/**
 * SHIELD: Security → Code — the findings of each target's latest scan.
 *
 * One row per finding (vulnerability, failed configuration check or
 * committed secret), open first and then by exposure-weighted priority. The
 * filters are sent to the server, which reads only the caller's current
 * environment. A secret is its rule, file and line; there is no value to
 * show. Changing a status needs permission to manage AI app security; the
 * server checks it and records each change.
 */

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import {
	CODE_FINDING_KINDS,
	CODE_FINDING_STATUSES,
	CODE_SEVERITY_ORDER,
	type CodeFindingList,
	type CodeFindingStatusValue,
	type CodeFindingView,
	type CodeScanSummary,
} from "@/lib/security/code/types";
import { getRequestHeaders } from "@/utils/api";
import CodeFindingDetailSheet from "./code-finding-detail";
import { AiMark, BODY_ROW, FINDINGS_API, FilterSelect, findingTitle, HEAD_ROW, LoadState, MUTED, NoScans, PriorityMark, SeverityMark, StatusMark, TABLE, targetLabel, targetText, useCodeSecurityLoad, when } from "./shared";

export type Filters = { app: string; targetType: string; kind: string; severity: string; status: string; ai: boolean; fix: boolean };
const NO_FILTERS: Filters = { app: "", targetType: "", kind: "", severity: "", status: "", ai: false, fix: false };

export function findingsUrl(filters: Filters, scanId: string | null): string {
	const p = new URLSearchParams();
	if (filters.app) p.set("app", filters.app);
	if (filters.targetType) p.set("targetType", filters.targetType);
	if (filters.kind) p.set("kind", filters.kind);
	if (filters.severity) p.set("severity", filters.severity);
	if (filters.status) p.set("status", filters.status);
	if (filters.ai) p.set("ai", "1");
	if (filters.fix) p.set("fix", "1");
	if (scanId) p.set("scan", scanId);
	const q = p.toString();
	return q ? `${FINDINGS_API}?${q}` : FINDINGS_API;
}

function where(f: CodeFindingView): { main: string; sub: string } {
	const m = getMessage();
	if (f.kind === "vulnerability") {
		return { main: `${f.packageName ?? ""}@${f.packageVersion ?? ""}`, sub: f.fixedVersion ? m.CODE_SECURITY_FIX_TO(f.fixedVersion) : m.CODE_SECURITY_NO_FIX };
	}
	return { main: f.line ? `${f.file}:${f.line}` : f.file, sub: m.CODE_SECURITY_KIND_LABEL[f.kind] || f.kind };
}

/**
 * `preset` starts the filters somewhere other than "any" (a repository opened from Repositories).
 * `lockApp` keeps them on the preset's app (SHIELD: Application security).
 */
export default function CodeFindings({ scan, onClearScan, preset, lockApp = false }: { scan: CodeScanSummary | null; onClearScan: () => void; preset?: Partial<Filters>; lockApp?: boolean }) {
	const m = getMessage();
	const [filters, setFilters] = useState<Filters>(() => ({ ...NO_FILTERS, ...preset }));
	const [open, setOpen] = useState<string | null>(null);
	const [saving, setSaving] = useState<string | null>(null);
	const [saveError, setSaveError] = useState("");
	const url = useMemo(() => findingsUrl(filters, scan?.id ?? null), [filters, scan?.id]);
	const { load, setLoad, reload, generation, pending } = useCodeSecurityLoad<CodeFindingList>(url);
	const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));

	const applyStatus = (fingerprint: string, status: CodeFindingStatusValue, note: string, updatedAt: string) =>
		setLoad((current) =>
			current.state !== "ready"
				? current
				: { state: "ready", data: { ...current.data, findings: current.data.findings.map((f) => (f.fingerprint === fingerprint ? { ...f, status, note, statusUpdatedAt: updatedAt } : f)) } }
		);

	const changeStatus = async (f: CodeFindingView, next: CodeFindingStatusValue) => {
		const mine = generation.current;
		setSaving(f.fingerprint);
		setSaveError("");
		try {
			const response = await fetch(FINDINGS_API, {
				method: "PUT",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ fingerprint: f.fingerprint, status: next, note: f.note }),
			});
			const body = (await response.json().catch(() => ({}))) as { data?: { status: CodeFindingStatusValue; note: string; updatedAt: string }; err?: string };
			if (!response.ok || !body.data) return setSaveError(body.err || m.CODE_FINDING_SAVE_FAILED);
			// The page moved to another environment meanwhile: its findings are reloaded, not patched.
			if (generation.current === mine) applyStatus(f.fingerprint, body.data.status, body.data.note, body.data.updatedAt);
		} catch {
			setSaveError(m.CODE_FINDING_SAVE_FAILED);
		} finally {
			setSaving(null);
		}
	};

	if (load.state !== "ready") return <LoadState load={load} pending={pending} onRetry={() => void reload()} />;
	const data = load.data;
	if (data.scans === 0) return <NoScans />;

	const openFindings = data.findings.filter((f) => f.status === "open");
	const apps = new Set(openFindings.map((f) => f.app));
	const signalsMissing = data.exposureUnavailable.map((s) => m.CODE_SECURITY_SIGNAL_LABEL[s] || s).join(", ");

	return (
		<div className="flex flex-col gap-4">
			{scan ? (
				<div className="flex flex-wrap items-center gap-3 rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm dark:border-stone-800 dark:bg-stone-900">
					<span className="font-medium">{m.CODE_SECURITY_FILTER_SCAN(targetText(scan))}</span>
					<span className={`text-xs ${MUTED}`}>
						{when(scan.createdAt)}
						{scan.commit ? ` · ${scan.commit.slice(0, 12)}` : ""}
						{scan.branch ? ` · ${scan.branch}` : ""}
					</span>
					{scan.latest ? null : <span className="text-xs text-amber-700 dark:text-amber-300">{m.CODE_SECURITY_SCAN_NOT_LATEST}</span>}
					<Button size="sm" variant="outline" className="ml-auto" onClick={onClearScan}>
						{m.CODE_SECURITY_CLEAR_SCAN}
					</Button>
				</div>
			) : null}

			<div className="grid grid-cols-2 gap-3 md:grid-cols-5">
				<Tile label={m.CODE_SECURITY_TILE_P1} value={openFindings.filter((f) => f.priority.priority === "P1").length} tone="text-red-600 dark:text-red-400" />
				<Tile label={m.CODE_SECURITY_TILE_P2} value={openFindings.filter((f) => f.priority.priority === "P2").length} tone="text-orange-600 dark:text-orange-400" />
				<Tile label={m.CODE_SECURITY_TILE_OPEN} value={openFindings.length} hint={m.CODE_SECURITY_TILE_APPS(apps.size)} />
				<Tile label={m.CODE_SECURITY_TILE_SECRETS} value={openFindings.filter((f) => f.kind === "secret").length} tone="text-red-600 dark:text-red-400" />
				<Tile label={m.CODE_SECURITY_TILE_AI} value={openFindings.filter((f) => f.aiComponent).length} tone="text-violet-600 dark:text-violet-400" />
			</div>

			<div className="flex flex-wrap items-center gap-2">
				{lockApp ? null : <FilterSelect label={m.CODE_SECURITY_FILTER_APP} value={filters.app} options={data.apps.map((a) => ({ value: a, label: a }))} onChange={(app) => set({ app })} />}
				<FilterSelect
					label={m.CODE_SECURITY_FILTER_TARGET}
					value={filters.targetType}
					options={data.targetTypes.map((t) => ({ value: t, label: targetLabel(t) }))}
					onChange={(targetType) => set({ targetType })}
				/>
				<FilterSelect
					label={m.CODE_SECURITY_FILTER_KIND}
					value={filters.kind}
					options={CODE_FINDING_KINDS.map((k) => ({ value: k, label: m.CODE_SECURITY_KIND_LABEL[k] || k }))}
					onChange={(kind) => set({ kind })}
				/>
				<FilterSelect
					label={m.CODE_SECURITY_FILTER_SEVERITY}
					value={filters.severity}
					options={CODE_SEVERITY_ORDER.map((s) => ({ value: s, label: m.CODE_SECURITY_SEVERITY_LABEL[s] || s }))}
					onChange={(severity) => set({ severity })}
				/>
				<FilterSelect
					label={m.CODE_SECURITY_FILTER_STATUS}
					value={filters.status}
					options={CODE_FINDING_STATUSES.map((s) => ({ value: s, label: m.CODE_SECURITY_STATUS_LABEL[s] || s }))}
					onChange={(status) => set({ status })}
				/>
				<label className="flex items-center gap-2 text-xs">
					<Switch checked={filters.ai} onCheckedChange={(ai) => set({ ai })} aria-label={m.CODE_SECURITY_FILTER_AI} />
					{m.CODE_SECURITY_FILTER_AI}
				</label>
				<label className="flex items-center gap-2 text-xs">
					<Switch checked={filters.fix} onCheckedChange={(fix) => set({ fix })} aria-label={m.CODE_SECURITY_FILTER_FIX} />
					{m.CODE_SECURITY_FILTER_FIX}
				</label>
				{data.canManage ? null : <span className={`text-xs ${MUTED}`}>{m.CODE_SECURITY_READ_ONLY}</span>}
			</div>

			{signalsMissing ? <p className={`text-xs ${MUTED}`}>{m.CODE_SECURITY_EXPOSURE_PARTIAL(signalsMissing)}</p> : null}
			{data.truncated ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.CODE_SECURITY_TRUNCATED(data.findings.length)}</p> : null}
			{saveError ? (
				<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
					{saveError}
				</p>
			) : null}

			{data.findings.length === 0 ? (
				<p className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">{m.CODE_SECURITY_FILTERED_EMPTY}</p>
			) : (
				<div className={TABLE}>
					<table className="w-full text-left text-sm">
						<thead className={`text-xs ${MUTED}`}>
							<tr className={HEAD_ROW}>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COL_PRIORITY}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COL_FINDING}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COL_WHERE}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COL_APP}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COL_SEVERITY}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COL_FIRST_SEEN}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COL_STATUS}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{data.findings.map((f) => {
								const w = where(f);
								const title = findingTitle(f);
								return (
									<tr key={`${f.fingerprint}:${f.scanId}`} className={BODY_ROW}>
										<td className="px-3 py-2 text-xs">
											<PriorityMark priority={f.priority.priority} score={f.priority.score} />
										</td>
										<td className="max-w-[24rem] px-3 py-2 text-xs">
											<button type="button" className="text-left font-medium hover:underline" onClick={() => setOpen(f.fingerprint)} aria-label={m.CODE_SECURITY_OPEN_DETAIL(title)}>
												{title}
											</button>
											<div className={`mt-0.5 flex flex-wrap gap-1 ${MUTED}`}>
												{f.aiComponent ? <AiMark /> : null}
												{f.priority.factors
													.filter((x) => x !== "ai_component")
													.map((x) => (
														<span key={x}>{m.CODE_SECURITY_FACTOR_LABEL[x]}</span>
													))
													.reduce<React.ReactNode[]>((acc, node, i) => (i ? [...acc, " · ", node] : [node]), [])}
											</div>
										</td>
										<td className="max-w-[18rem] break-all px-3 py-2 text-xs">
											<div className="font-mono">{w.main}</div>
											<div className={`font-sans ${MUTED}`}>{w.sub}</div>
										</td>
										<td className="px-3 py-2 text-xs">
											<div>{f.app}</div>
											<div className={MUTED}>
												{targetLabel(f.targetType)} {f.targetName}
											</div>
										</td>
										<td className="px-3 py-2 text-xs">
											<SeverityMark severity={f.severity} />
											{f.cvss !== null ? <div className={`mt-0.5 ${MUTED}`}>{f.cvss.toFixed(1)}</div> : null}
										</td>
										<td className="whitespace-nowrap px-3 py-2 text-xs">{when(f.firstSeen)}</td>
										<td className="px-3 py-2 text-xs">
											{data.canManage ? (
												<Select value={f.status} disabled={saving === f.fingerprint} onValueChange={(next) => void changeStatus(f, next as CodeFindingStatusValue)}>
													<SelectTrigger className="h-8 w-[140px] text-xs" aria-label={m.CODE_SECURITY_STATUS_FOR(title)}>
														<SelectValue />
													</SelectTrigger>
													<SelectContent>
														{CODE_FINDING_STATUSES.map((s) => (
															<SelectItem key={s} value={s}>
																{m.CODE_SECURITY_STATUS_LABEL[s] || s}
															</SelectItem>
														))}
													</SelectContent>
												</Select>
											) : (
												<StatusMark status={f.status} />
											)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}

			<CodeFindingDetailSheet
				fingerprint={open}
				onClose={() => setOpen(null)}
				onSaved={(fingerprint, saved) => applyStatus(fingerprint, saved.status, saved.note, saved.updatedAt)}
			/>
		</div>
	);
}
