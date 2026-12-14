"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, CloudOff, FileSearch, Loader2, Play, ShieldAlert, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { formatDateTime } from "@/utils/date";
import FindingDetail, {
	type FindingRow as DetailRow,
} from "@/components/(playground)/sensitive-data/finding-detail";
import EntityLink from "@/components/(playground)/collector/entity-link";
import AppPicker, { linkedApp } from "@/components/(playground)/security/app-picker";

// Sensitive data found in content the platform already holds.
//
// The screen says three things a reviewer needs before reading any number:
// what was inspected, which connector did it, and whether that connector sent
// anything outside this deployment.

type SummaryRow = {
	entity: string;
	severity: string;
	findings: number;
	subjects: number;
	distinct_values: number;
	people: number;
};

type FindingRow = DetailRow;

type ScanResult = {
	scanId: string;
	connectorType: string;
	sentContentOffPremise: boolean;
	spansRead: number;
	subjectsInspected: number;
	findingsWritten: number;
	/** SHIELD: scan feedback — absent from a server that predates it. */
	newFindings?: number;
	knownFindings?: number;
};

// SHIELD: scan feedback — a scan takes up to a minute, so the page says what
// is being inspected while it runs, what it found when it is done (new
// findings apart from ones already listed), and why when it failed. The
// server finishes a scan whoever is watching, so leaving is safe.
type ScanState =
	| { phase: "idle" }
	| { phase: "running" }
	| { phase: "done"; result: ScanResult }
	| { phase: "failed"; error: string };

/** Spans one scan reads; sent with the request so the page can say it. */
export const SCAN_SPAN_LIMIT = 2000;

/** What a finished scan says. */
export function scanSummary(result: ScanResult, days: number): string {
	const m = getMessage();
	const texts = Number(result.subjectsInspected) || 0;
	if (texts === 0) return m.SENSITIVE_DATA_SCAN_NOTHING(days);
	const written = Number(result.findingsWritten) || 0;
	const known = typeof result.knownFindings === "number" ? result.knownFindings : 0;
	const fresh = typeof result.newFindings === "number" ? result.newFindings : Math.max(written - known, 0);
	return m.SENSITIVE_DATA_SCAN_DONE(texts, Number(result.spansRead) || 0, fresh, known);
}

const SEVERITY_STYLES: Record<string, string> = {
	critical: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
	high: "bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-300",
	medium: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
	low: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300",
};

function entityLabel(entity: string): string {
	return entity.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

const HEADER_TONE =
	"border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300";

const WINDOW_DAYS = 30;

function windowBody(extra: Record<string, unknown> = {}) {
	const end = new Date();
	const start = new Date(end.getTime() - WINDOW_DAYS * 86400000);
	return {
		timeLimit: { start: start.toISOString(), end: end.toISOString() },
		...extra,
	};
}

export default function SensitiveDataPage() {
	const pingStatus = useRootStore(getPingStatus);
	const [scanState, setScanState] = useState<ScanState>({ phase: "idle" });
	const [opened, setOpened] = useState<FindingRow | null>(null);
	// SHIELD: security per app — only findings from one app's spans (?app= from its Security tab).
	// Read once on the client; the picker renders only after mounting, so the server's "" never mismatches.
	const [app, setApp] = useState(linkedApp);
	const [pickerWindow] = useState(() => windowBody().timeLimit);

	const summary = useFetchWrapper<SummaryRow[]>();
	const findings = useFetchWrapper<FindingRow[]>();
	const scan = useFetchWrapper<ScanResult[]>();

	const load = useCallback(() => {
		summary.fireRequest({
			body: JSON.stringify(windowBody(app ? { app } : {})),
			requestType: "POST",
			url: "/api/inspection/findings",
			responseDataKey: "data",
			failureCb: (err?: string) =>
				toast.error(err || getMessage().CANNOT_CONNECT_TO_SERVER, {
					id: "sensitive-data",
				}),
		});
		findings.fireRequest({
			body: JSON.stringify(windowBody({ limit: 200, ...(app ? { app } : {}) })),
			requestType: "POST",
			url: "/api/inspection/findings/detail",
			responseDataKey: "data",
			failureCb: (err?: string) =>
				toast.error(err || getMessage().CANNOT_CONNECT_TO_SERVER, {
					id: "sensitive-data-detail",
				}),
		});
		// fireRequest identities change per render in this hook, so the
		// callbacks are intentionally not dependencies.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [app]);

	const runScan = useCallback(() => {
		setScanState({ phase: "running" });
		scan.fireRequest({
			body: JSON.stringify(windowBody({ limit: SCAN_SPAN_LIMIT })),
			requestType: "POST",
			url: "/api/inspection/scan",
			responseDataKey: "data",
			successCb: (response: ScanResult[]) => {
				const result = Array.isArray(response) ? response[0] : null;
				if (!result) {
					setScanState({ phase: "failed", error: getMessage().OPERATION_FAILED });
					return;
				}
				setScanState({ phase: "done", result });
				toast.success(scanSummary(result, WINDOW_DAYS), { id: "sensitive-data-scan" });
				load();
			},
			failureCb: (err?: string) => {
				const error = err || getMessage().CANNOT_CONNECT_TO_SERVER;
				setScanState({ phase: "failed", error });
				toast.error(error, { id: "sensitive-data-scan" });
			},
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [load]);
	const running = scanState.phase === "running";
	const lastScan = scanState.phase === "done" ? scanState.result : null;

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	// Defensive: an unexpected response shape should render as "nothing yet"
	// rather than throw inside a render pass, which takes the whole page down.
	const rows = Array.isArray(summary.data) ? summary.data : [];
	const detail = Array.isArray(findings.data) ? findings.data : [];
	const total = rows.reduce((sum, row) => sum + Number(row.findings || 0), 0);

	return (
		<div className="flex flex-col w-full h-full">
			<FeaturePageHeader
				eyebrow={getMessage().SIDEBAR_DEVELOP}
				title={getMessage().FEATURE_SENSITIVE_DATA}
				description={getMessage().SENSITIVE_DATA_PURPOSE}
				icon={<FileSearch className="h-4 w-4" />}
				tone={HEADER_TONE}
				actions={
					<Button size="sm" onClick={runScan} disabled={running}>
						{running ? <Loader2 className="w-3.5 h-3.5 mr-2 animate-spin" /> : <Play className="w-3.5 h-3.5 mr-2" />}
						{running ? getMessage().SENSITIVE_DATA_INSPECTING : getMessage().SENSITIVE_DATA_RUN}
					</Button>
				}
			/>

			<div className="flex flex-col w-full h-full p-4 gap-4 overflow-auto">
				<div className="flex items-center justify-end">
					<AppPicker value={app} onChange={setApp} timeLimit={pickerWindow} />
				</div>
				{running ? (
					<div role="status" aria-live="polite" className="flex items-start gap-3 rounded-md border border-sky-200 bg-sky-50 p-3 text-sm dark:border-sky-900 dark:bg-sky-950">
						<Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-sky-600 dark:text-sky-400" />
						<div className="flex flex-col gap-0.5">
							<span className="font-medium text-stone-800 dark:text-stone-100">{getMessage().SENSITIVE_DATA_SCAN_RUNNING(WINDOW_DAYS, SCAN_SPAN_LIMIT)}</span>
							<span className="text-stone-600 dark:text-stone-300">{getMessage().SENSITIVE_DATA_SCAN_RUNNING_HINT}</span>
						</div>
					</div>
				) : null}
				{scanState.phase === "failed" ? (
					<div role="alert" className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm dark:border-red-900 dark:bg-red-950">
						<div className="flex items-start gap-3">
							<XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
							<div className="flex flex-col gap-0.5">
								<span className="font-medium text-red-800 dark:text-red-200">{getMessage().SENSITIVE_DATA_SCAN_FAILED}</span>
								<span className="text-red-700 dark:text-red-300">{scanState.error}</span>
								<span className="text-stone-600 dark:text-stone-300">{getMessage().SENSITIVE_DATA_SCAN_FAILED_HINT}</span>
							</div>
						</div>
						<div className="flex gap-2">
							<Button size="sm" variant="ghost" onClick={() => setScanState({ phase: "idle" })}>
								{getMessage().SENSITIVE_DATA_SCAN_DISMISS}
							</Button>
							<Button size="sm" variant="outline" onClick={runScan}>
								{getMessage().SENSITIVE_DATA_SCAN_RETRY}
							</Button>
						</div>
					</div>
				) : null}
				{lastScan ? (
					<div role="status" className="flex flex-wrap items-center gap-3 rounded-md border border-stone-200 dark:border-stone-700 p-3 text-sm">
						<CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
						<span className="text-stone-700 dark:text-stone-200">{scanSummary(lastScan, WINDOW_DAYS)}</span>
						<Badge variant="outline">{lastScan.connectorType}</Badge>
						{lastScan.sentContentOffPremise ? (
							<Badge className="bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
								<AlertTriangle className="w-3 h-3 mr-1" />
								{getMessage().SENSITIVE_DATA_SCAN_OFF_PREMISE}
							</Badge>
						) : (
							<Badge className="bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
								<CloudOff className="w-3 h-3 mr-1" />
								{getMessage().SENSITIVE_DATA_SCAN_LOCAL}
							</Badge>
						)}
					</div>
				) : null}

				{total === 0 ? (
					<div className="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-stone-300 dark:border-stone-700 p-10 text-center">
						<ShieldAlert className="w-8 h-8 text-stone-400" />
						<p className="text-stone-600 dark:text-stone-300 font-medium">{getMessage().SENSITIVE_DATA_EMPTY(WINDOW_DAYS)}</p>
						<p className="text-stone-500 dark:text-stone-400 text-sm max-w-md">{getMessage().SENSITIVE_DATA_EMPTY_HINT}</p>
					</div>
				) : (
					<>
						<div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
							{rows.map((row) => (
								<div
									key={row.entity}
									className="rounded-md border border-stone-200 dark:border-stone-700 p-3"
								>
									<div className="flex items-center justify-between gap-2">
										<span className="font-medium text-stone-800 dark:text-stone-200">
											{entityLabel(row.entity)}
										</span>
										<Badge
											className={
												SEVERITY_STYLES[row.severity] || SEVERITY_STYLES.low
											}
										>
											{row.severity}
										</Badge>
									</div>
									<p className="mt-2 text-2xl font-semibold text-stone-900 dark:text-stone-100">
										{row.findings}
									</p>
									<p className="text-xs text-stone-500 dark:text-stone-400">
										{row.distinct_values} distinct values across {row.subjects}{" "}
										texts
										{/* SHIELD: security per app — an app's spans carry its servers' user, not people. */}
										{!app && Number(row.people) > 0 ? `, ${row.people} people` : ""}
									</p>
								</div>
							))}
						</div>

						<div className="shrink-0 rounded-md border border-stone-200 dark:border-stone-700 overflow-hidden">
							<table className="w-full text-sm">
								<thead className="bg-stone-50 dark:bg-stone-900 text-stone-500 dark:text-stone-400">
									<tr>
										<th className="text-left font-medium px-3 py-2">Kind</th>
										<th className="text-left font-medium px-3 py-2">Sample</th>
										<th className="text-left font-medium px-3 py-2">Where</th>
										<th className="text-left font-medium px-3 py-2">Who</th>
										<th className="text-left font-medium px-3 py-2">When</th>
									</tr>
								</thead>
								<tbody>
									{detail.map((row, index) => (
										<tr
											key={`${row.rule_id}-${index}`}
											onClick={() => setOpened(row)}
											role="button"
											tabIndex={0}
											onKeyDown={(event) => {
												if (event.key === "Enter" || event.key === " ") {
													event.preventDefault();
													setOpened(row);
												}
											}}
											className="border-t border-stone-200 dark:border-stone-700 cursor-pointer hover:bg-stone-50 dark:hover:bg-stone-900 focus:bg-stone-50 dark:focus:bg-stone-900 outline-hidden"
										>
											<td className="px-3 py-2">
												<Badge
													className={
														SEVERITY_STYLES[row.severity] || SEVERITY_STYLES.low
													}
												>
													{entityLabel(row.entity)}
												</Badge>
											</td>
											{/* Redacted by the detector; the value itself is never stored. */}
											<td className="px-3 py-2 font-mono text-stone-600 dark:text-stone-300">
												{row.excerpt || "—"}
											</td>
											<td className="px-3 py-2 text-stone-500 dark:text-stone-400">
												{getMessage().SENSITIVE_DATA_FIELD_LABELS[row.field] ?? row.field}
												{row.service_name ? <div className="text-xs text-stone-400">{row.service_name}</div> : null}
											</td>
											<td className="px-3 py-2 text-stone-600 dark:text-stone-300">
												<EntityLink kind="person" name={row.user_name} isolate />
												{row.host_name ? (
													<span className="text-stone-400">
														{" · "}
														<EntityLink kind="computer" name={row.host_name} isolate />
													</span>
												) : null}
											</td>
											<td className="px-3 py-2 text-stone-500 dark:text-stone-400">
												{formatDateTime(row.found_at, undefined, row.found_at)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</>
				)}
			</div>

			<FindingDetail finding={opened} onClose={() => setOpened(null)} />
		</div>
	);
}
