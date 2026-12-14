"use client";

/**
 * SHIELD: Detections → Vulnerabilities (passive IAST).
 *
 * Where the project's apps put request input into SQL, commands, file
 * paths, URLs or code without parameterizing it, as their runtime
 * protection saw in normal traffic (sdk/rasp/README.md "Passive IAST"):
 * one row per finding (route, sink, input key, rule), with the app's own
 * code location, when it was first and last seen, and the status the team
 * set. Never an input value: the input is named by its location
 * (`query.id`). Changing a status needs permission to manage policies; the
 * server checks it and records each change.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Tile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { RASP_VULN_STATUSES, type RaspVulnStatus, type RaspVulnerability, type RaspVulnerabilityList } from "@/lib/security/rasp/vulnerability-types";
import { getDatabaseConfigList, getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

const ALL = "__all__";
const API = "/api/app-security/rasp/vulnerabilities";
const DAY_MS = 86_400_000;

type Load = { state: "loading" } | { state: "forbidden" } | { state: "error" } | { state: "ready"; data: RaspVulnerabilityList };

const STATUS_TONE: Record<RaspVulnStatus, string> = {
	open: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	fixed: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	accepted_risk: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
};
const MUTED = "text-stone-500 dark:text-stone-400";

/** A ClickHouse time ("2026-10-30 10:00:00.000", UTC) for display. */
function when(value: string): string {
	if (!value) return "—";
	const iso = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
	return formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" });
}

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
	const m = getMessage();
	return (
		<Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
			<SelectTrigger className="h-8 w-[180px] text-xs" aria-label={label}>
				<SelectValue placeholder={label} />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={ALL}>{m.RASP_VULN_FILTER_ALL(label)}</SelectItem>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

/** The finding in one line: its rule's name. */
export function vulnTitle(v: Pick<RaspVulnerability, "rule">): string {
	return getMessage().RASP_VULN_RULE_LABEL[v.rule] || v.rule;
}

/** With `app`, one app's findings (SHIELD: Application security): the server filters, and the page offers no other app. */
export default function RaspVulnerabilities({ app: lockedApp }: { app?: string } = {}) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	// The environment the page shows; a switch starts a new load and drops answers for the old one.
	const configId = useRootStore(getDatabaseConfigList)?.find((c) => c.isCurrent)?.id ?? "";
	const generation = useRef(0);
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [app, setApp] = useState("");
	const [status, setStatus] = useState("");
	const [saving, setSaving] = useState<string | null>(null);
	const [saveError, setSaveError] = useState("");
	// SHIELD: security drill-down — ?fingerprint= opens one finding (a detection links here by it, #19).
	const [only, setOnly] = useState("");
	const [reappeared, setReappeared] = useState(false);
	useEffect(() => {
		const fp = new URLSearchParams(globalThis.location?.search || "").get("fingerprint");
		if (fp && /^[A-Za-z0-9_-]{1,128}$/.test(fp)) setOnly(fp);
	}, []);

	// Findings are long-lived: the page looks back at least 30 days, whatever shorter range the filter holds.
	const range = useMemo(() => {
		const end = filter.timeLimit?.end ? new Date(filter.timeLimit.end) : new Date();
		const chosen = filter.timeLimit?.start ? new Date(filter.timeLimit.start) : new Date(end.getTime() - 30 * DAY_MS);
		const start = new Date(Math.min(chosen.getTime(), end.getTime() - 30 * DAY_MS));
		return { start: start.toISOString(), end: end.toISOString() };
	}, [filter.timeLimit?.start, filter.timeLimit?.end]);

	const fetchData = useCallback(async () => {
		const mine = ++generation.current;
		// Only the latest load may set what the page shows.
		const settle = (next: Load) => {
			if (generation.current === mine) setLoad(next);
		};
		setLoad({ state: "loading" });
		try {
			const params = new URLSearchParams({ start: range.start, end: range.end, ...(lockedApp ? { app: lockedApp } : {}) });
			const response = await fetch(`${API}?${params.toString()}`, { headers: getRequestHeaders({}) });
			if (response.status === 401 || response.status === 403) return settle({ state: "forbidden" });
			if (!response.ok) return settle({ state: "error" });
			const body = (await response.json()) as { data?: RaspVulnerabilityList };
			if (!body.data) return settle({ state: "error" });
			settle({ state: "ready", data: body.data });
		} catch {
			settle({ state: "error" });
		}
	}, [range, lockedApp]);

	// Load once the ping has answered, success or not: a failed ping ends in the error state with a retry.
	useEffect(() => {
		if (pingStatus === "pending") {
			generation.current++;
			setLoad({ state: "loading" });
			return;
		}
		void fetchData();
	}, [fetchData, pingStatus, configId]);

	const changeStatus = async (fingerprint: string, next: RaspVulnStatus) => {
		const mine = generation.current;
		setSaving(fingerprint);
		setSaveError("");
		try {
			const response = await fetch(API, {
				method: "PUT",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ fingerprint, status: next }),
			});
			const body = (await response.json().catch(() => ({}))) as { data?: { status: RaspVulnStatus; updatedAt: string }; err?: string };
			if (!response.ok || !body.data) {
				setSaveError(body.err || m.RASP_VULN_SAVE_FAILED);
				return;
			}
			const saved = body.data;
			// The page moved to another environment meanwhile: its findings are reloaded, not patched.
			if (generation.current !== mine) return;
			setLoad((current) =>
				current.state !== "ready"
					? current
					: {
							state: "ready",
							data: {
								...current.data,
								vulnerabilities: current.data.vulnerabilities.map((v) =>
									v.fingerprint === fingerprint ? { ...v, status: saved.status, statusUpdatedAt: saved.updatedAt, seenSinceFixed: false } : v
								),
							},
						}
			);
		} catch {
			setSaveError(m.RASP_VULN_SAVE_FAILED);
		} finally {
			setSaving(null);
		}
	};

	if (pingStatus === "pending" || load.state === "loading") return <IntermediateState type="loading" />;
	if (load.state === "forbidden") {
		return <p className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">{m.RASP_VULN_FORBIDDEN}</p>;
	}
	if (load.state === "error") {
		return (
			<div className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
				{m.RASP_VULN_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void fetchData()}>
					{m.RASP_VULN_RETRY}
				</Button>
			</div>
		);
	}

	const { vulnerabilities, canManage, unavailable } = load.data;
	const apps = Array.from(new Set(vulnerabilities.flatMap((v) => v.apps))).sort();
	const shown = vulnerabilities.filter((v) => (!only || v.fingerprint === only) && (!reappeared || v.seenSinceFixed) && (!app || v.apps.includes(app)) && (!status || v.status === status));
	const counts = {
		open: vulnerabilities.filter((v) => v.status === "open").length,
		fixed: vulnerabilities.filter((v) => v.status === "fixed").length,
		accepted: vulnerabilities.filter((v) => v.status === "accepted_risk").length,
		reappeared: vulnerabilities.filter((v) => v.seenSinceFixed).length,
	};

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<Tile label={m.RASP_VULN_TILE_OPEN} value={counts.open} hint={m.RASP_VULN_TILE_APPS(apps.length)} tone="text-amber-600 dark:text-amber-400" onClick={() => setStatus(status === "open" ? "" : "open")} pressed={status === "open"} />
				<Tile label={m.RASP_VULN_TILE_FIXED} value={counts.fixed} tone="text-emerald-600 dark:text-emerald-400" onClick={() => setStatus(status === "fixed" ? "" : "fixed")} pressed={status === "fixed"} />
				<Tile label={m.RASP_VULN_TILE_ACCEPTED} value={counts.accepted} onClick={() => setStatus(status === "accepted_risk" ? "" : "accepted_risk")} pressed={status === "accepted_risk"} />
				<Tile label={m.RASP_VULN_TILE_REAPPEARED} value={counts.reappeared} tone="text-red-600 dark:text-red-400" onClick={() => setReappeared((v) => !v)} pressed={reappeared} />
			</div>

			<div className="flex flex-wrap items-center gap-2">
				{lockedApp ? null : <FilterSelect label={m.RASP_VULN_FILTER_APP} value={app} options={apps.map((a) => ({ value: a, label: a }))} onChange={setApp} />}
				<FilterSelect
					label={m.RASP_VULN_FILTER_STATUS}
					value={status}
					options={RASP_VULN_STATUSES.map((s) => ({ value: s, label: m.RASP_VULN_STATUS_LABEL[s] || s }))}
					onChange={setStatus}
				/>
				{only ? (
					<Button size="sm" variant="outline" onClick={() => setOnly("")}>
						{m.DRILL_SHOW_ALL}
					</Button>
				) : null}
				{canManage ? null : <span className={`text-xs ${MUTED}`}>{m.RASP_VULN_READ_ONLY}</span>}
			</div>

			{saveError ? (
				<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
					{saveError}
				</p>
			) : null}

			{shown.length === 0 ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">
					<p className="font-medium">{app || status || only || reappeared ? m.RASP_VULN_FILTERED_EMPTY : unavailable ? m.RASP_VULN_UNAVAILABLE : m.RASP_VULN_EMPTY}</p>
					{app || status ? null : <p className="mt-1 text-xs">{m.RASP_VULN_EMPTY_HINT}</p>}
				</div>
			) : (
				<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
					<table className="w-full text-left text-sm">
						<thead className={`text-xs ${MUTED}`}>
							<tr className="border-b border-stone-200 dark:border-stone-800">
								<th className="px-3 py-2 font-medium">{m.RASP_VULN_COL_FINDING}</th>
								<th className="px-3 py-2 font-medium">{m.RASP_VULN_COL_WHERE}</th>
								<th className="px-3 py-2 font-medium">{m.RASP_VULN_COL_LOCATION}</th>
								<th className="px-3 py-2 font-medium">{m.RASP_VULN_COL_APPS}</th>
								<th className="px-3 py-2 font-medium">{m.RASP_VULN_COL_SEEN}</th>
								<th className="px-3 py-2 font-medium">{m.RASP_VULN_COL_STATUS}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{shown.map((v) => (
								<tr key={v.fingerprint} className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
									<td className="max-w-88 px-3 py-2 text-xs">
										<div className="font-medium">{vulnTitle(v)}</div>
										<div className={MUTED}>{m.RASP_VULN_ADVICE[v.rule] || ""}</div>
									</td>
									<td className="max-w-[24rem] wrap-break-word px-3 py-2 text-xs">
										<div className="font-mono">{[v.method, v.route].filter(Boolean).join(" ") || "—"}</div>
										<div className={`font-mono ${MUTED}`}>{m.RASP_VULN_INPUT_TO_SINK(v.inputKey, v.sink)}</div>
									</td>
									<td className="max-w-[18rem] break-all px-3 py-2 font-mono text-xs">{v.location || <span className={`font-sans ${MUTED}`}>{m.RASP_VULN_NO_LOCATION}</span>}</td>
									<td className="px-3 py-2 text-xs">
										<div>{v.apps.join(", ") || "—"}</div>
										{v.environments.length ? <div className={MUTED}>{v.environments.join(", ")}</div> : null}
									</td>
									<td className="whitespace-nowrap px-3 py-2 text-xs">
										<div>{m.RASP_VULN_SEEN(v.count, when(v.lastSeen))}</div>
										<div className={MUTED}>{m.RASP_VULN_FIRST_SEEN(when(v.firstSeen))}</div>
										{v.seenSinceFixed ? <div className="text-red-600 dark:text-red-400">{m.RASP_VULN_SEEN_AGAIN}</div> : null}
									</td>
									<td className="px-3 py-2 text-xs">
										{canManage ? (
											<Select value={v.status} disabled={saving === v.fingerprint} onValueChange={(next) => void changeStatus(v.fingerprint, next as RaspVulnStatus)}>
												<SelectTrigger className="h-8 w-[150px] text-xs" aria-label={m.RASP_VULN_STATUS_FOR(vulnTitle(v))}>
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													{RASP_VULN_STATUSES.map((s) => (
														<SelectItem key={s} value={s}>
															{m.RASP_VULN_STATUS_LABEL[s] || s}
														</SelectItem>
													))}
												</SelectContent>
											</Select>
										) : (
											<span className={`inline-flex rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${STATUS_TONE[v.status]}`}>{m.RASP_VULN_STATUS_LABEL[v.status] || v.status}</span>
										)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}
