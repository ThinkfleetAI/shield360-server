"use client";

/**
 * SHIELD: Detections → Sandbox decisions.
 *
 * What NVIDIA OpenShell sandboxes' policies allowed and denied — connections,
 * HTTP requests, SSH sessions, process launches — and the policies they
 * loaded, as the collector read them from the sandboxes' logs. Beside guard
 * events and prompt-injection detections, the other decisions made about
 * what AI agents do. The HTTP path appears only where content capture is
 * "full"; a query string, body, header or command line never does.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Tile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { OPENSHELL_CLASSES, OPENSHELL_DECISIONS } from "@/lib/platform/openshell/attributes";
import type { OpenShellDecisionRow, OpenShellSummary } from "@/lib/platform/openshell/queries";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

const ALL = "__all__";

type Filters = { decision: string; class: string; sandbox: string; destination: string };
const NO_FILTERS: Filters = { decision: "", class: "", sandbox: "", destination: "" };

type Data = { rows: OpenShellDecisionRow[]; summary: OpenShellSummary };
type Load = { state: "loading" } | { state: "forbidden" } | { state: "error" } | { state: "ready"; data: Data };

const DECISION_TONE: Record<string, string> = {
	allow: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	deny: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
};
const NEUTRAL_TONE = "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700";

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
	const m = getMessage();
	return (
		<Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
			<SelectTrigger className="h-8 w-[160px] text-xs" aria-label={label}>
				<SelectValue placeholder={label} />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={ALL}>{m.OPENSHELL_FILTER_ALL(label)}</SelectItem>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

/** What a row was about, in one line. */
export function decisionSubject(r: OpenShellDecisionRow): string {
	const m = getMessage();
	if (r.cls === "config") return r.policyChanged ? m.OPENSHELL_SUBJECT_POLICY_CHANGED(r.policyHash.slice(0, 12)) : m.OPENSHELL_SUBJECT_POLICY_LOADED(r.policyHash.slice(0, 12));
	if (r.cls === "process") return m.OPENSHELL_SUBJECT_PROCESS(r.executable || "—");
	const destination = r.destinationHost ? `${r.destinationHost}${r.destinationPort ? `:${r.destinationPort}` : ""}` : "";
	const request = [r.httpMethod, `${destination}${r.httpPath}`].filter(Boolean).join(" ");
	return request || destination || "—";
}

export default function SandboxDecisions() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const [filters, setFilters] = useState<Filters>(NO_FILTERS);
	const [destinationDraft, setDestinationDraft] = useState("");
	const [load, setLoad] = useState<Load>({ state: "loading" });

	const range = useMemo(() => {
		const end = filter.timeLimit?.end ? new Date(filter.timeLimit.end) : new Date();
		const start = filter.timeLimit?.start ? new Date(filter.timeLimit.start) : new Date(end.getTime() - 86400000);
		return { start: start.toISOString(), end: end.toISOString() };
	}, [filter.timeLimit?.start, filter.timeLimit?.end]);

	// A link from an alert opens one sandbox (?sandbox=…). SHIELD: security drill-down — a detection opens
	// one decision: ?decision=, ?destination= narrow to it and ?at= marks its row (decisions carry no id).
	const [markedAt, setMarkedAt] = useState("");
	useEffect(() => {
		const params = new URLSearchParams(globalThis.location?.search || "");
		const sandbox = params.get("sandbox");
		const decision = params.get("decision");
		const destination = params.get("destination");
		const at = params.get("at");
		setFilters((f) => ({
			...f,
			...(sandbox && /^[A-Za-z0-9_.:@/-]{1,128}$/.test(sandbox) ? { sandbox } : {}),
			...(decision && (OPENSHELL_DECISIONS as readonly string[]).includes(decision) ? { decision } : {}),
			...(destination && /^[A-Za-z0-9_.:-]{1,253}$/.test(destination) ? { destination } : {}),
		}));
		if (destination && /^[A-Za-z0-9_.:-]{1,253}$/.test(destination)) setDestinationDraft(destination);
		if (at && at.length <= 40) setMarkedAt(at);
	}, []);

	const fetchData = useCallback(async () => {
		setLoad({ state: "loading" });
		try {
			const params = new URLSearchParams({ start: range.start, end: range.end, limit: "200" });
			for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
			const response = await fetch(`/api/openshell/decisions?${params.toString()}`, { headers: getRequestHeaders({}) });
			if (response.status === 401 || response.status === 403) return setLoad({ state: "forbidden" });
			if (!response.ok) return setLoad({ state: "error" });
			const body = (await response.json()) as { data?: Data };
			if (!body.data) return setLoad({ state: "error" });
			setLoad({ state: "ready", data: body.data });
		} catch {
			setLoad({ state: "error" });
		}
	}, [range, filters]);

	// Load once the ping has answered, success or not: a failed ping ends in the error state with a retry.
	useEffect(() => {
		if (pingStatus === "pending") return;
		void fetchData();
	}, [fetchData, pingStatus]);

	const set = (key: keyof Filters, value: string) => setFilters((current) => ({ ...current, [key]: value }));

	if (pingStatus === "pending" || load.state === "loading") return <IntermediateState type="loading" />;
	if (load.state === "forbidden") {
		return <p className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">{m.OPENSHELL_FORBIDDEN}</p>;
	}
	if (load.state === "error") {
		return (
			<div className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
				{m.OPENSHELL_DECISIONS_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void fetchData()}>
					{m.OPENSHELL_RETRY}
				</Button>
			</div>
		);
	}

	const { rows, summary } = load.data;
	const filtered = Object.values(filters).some(Boolean);

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-3 md:grid-cols-5">
				<Tile label={m.OPENSHELL_TILE_DECISIONS} value={summary.total} hint={m.OPENSHELL_TILE_SANDBOXES_HINT(summary.sandboxes)} />
				<Tile label={m.OPENSHELL_TILE_ALLOWED} value={summary.allowed} tone="text-emerald-600 dark:text-emerald-400" />
				<Tile label={m.OPENSHELL_TILE_DENIED} value={summary.denied} tone="text-red-600 dark:text-red-400" />
				<Tile label={m.OPENSHELL_TILE_POLICY_CHANGES} value={summary.policyChanges} tone="text-amber-600 dark:text-amber-400" />
				<div className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
					<div className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.OPENSHELL_TOP_DENIED}</div>
					{summary.topDenied.length ? (
						<ul className="mt-1 space-y-0.5 text-xs text-stone-700 dark:text-stone-300">
							{summary.topDenied.map((d) => (
								<li key={d.destination} className="flex justify-between gap-2">
									<span className="truncate">{d.destination}</span>
									<span className="tabular-nums">{d.count.toLocaleString()}</span>
								</li>
							))}
						</ul>
					) : (
						<div className="mt-1 text-xs text-stone-500 dark:text-stone-400">—</div>
					)}
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<FilterSelect label={m.OPENSHELL_FILTER_DECISION} value={filters.decision} options={OPENSHELL_DECISIONS.map((v) => ({ value: v, label: m.OPENSHELL_DECISION_LABELS[v] || v }))} onChange={(v) => set("decision", v)} />
				<FilterSelect label={m.OPENSHELL_FILTER_CLASS} value={filters.class} options={OPENSHELL_CLASSES.map((v) => ({ value: v, label: m.OPENSHELL_CLASS_LABELS[v] || v }))} onChange={(v) => set("class", v)} />
				{filters.sandbox ? (
					<Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => set("sandbox", "")}>
						{m.OPENSHELL_CLEAR_SANDBOX(filters.sandbox)}
					</Button>
				) : null}
				<form
					className="flex items-center gap-1"
					onSubmit={(event) => {
						event.preventDefault();
						set("destination", destinationDraft.trim());
					}}
				>
					<Input
						value={destinationDraft}
						onChange={(event) => setDestinationDraft(event.target.value)}
						placeholder={m.OPENSHELL_FILTER_DESTINATION}
						aria-label={m.OPENSHELL_FILTER_DESTINATION}
						className="h-8 w-[200px] text-xs"
						maxLength={128}
					/>
				</form>
			</div>

			{rows.length === 0 ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">
					<p className="font-medium">{filtered ? m.OPENSHELL_EMPTY_FILTERED : m.OPENSHELL_EMPTY_TITLE}</p>
					{filtered ? null : <p className="mt-1 text-xs">{m.OPENSHELL_EMPTY_BODY}</p>}
				</div>
			) : (
				<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
					<table className="w-full text-left text-sm">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr className="border-b border-stone-200 dark:border-stone-800">
								<th className="px-3 py-2 font-medium">{m.OPENSHELL_COLUMN_WHEN}</th>
								<th className="px-3 py-2 font-medium">{m.OPENSHELL_COLUMN_DECISION}</th>
								<th className="px-3 py-2 font-medium">{m.OPENSHELL_COLUMN_WHAT}</th>
								<th className="px-3 py-2 font-medium">{m.OPENSHELL_COLUMN_BINARY}</th>
								<th className="px-3 py-2 font-medium">{m.OPENSHELL_COLUMN_RULE}</th>
								<th className="px-3 py-2 font-medium">{m.OPENSHELL_COLUMN_SANDBOX}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{rows.map((r, i) => (
								<tr
									key={`${r.time}-${r.sandboxId}-${i}`}
									aria-current={markedAt && r.time === markedAt ? "true" : undefined}
									className={`border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60 ${markedAt && r.time === markedAt ? "bg-amber-50 dark:bg-amber-950/30" : ""}`}
								>
									<td className="whitespace-nowrap px-3 py-2 text-xs tabular-nums">{formatDateTime(r.time, { dateStyle: "medium", timeStyle: "medium" })}</td>
									<td className="px-3 py-2">
										{r.decision ? (
											<span className={`inline-flex rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${DECISION_TONE[r.decision] || NEUTRAL_TONE}`}>
												{m.OPENSHELL_DECISION_LABELS[r.decision] || r.decision}
											</span>
										) : (
											<span className={`inline-flex rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${NEUTRAL_TONE}`}>{m.OPENSHELL_CLASS_LABELS[r.cls] || r.cls}</span>
										)}
									</td>
									<td className="max-w-md wrap-break-word px-3 py-2 text-xs">
										<div>{decisionSubject(r)}</div>
										<div className="text-stone-500 dark:text-stone-400">
											{[m.OPENSHELL_CLASS_LABELS[r.cls] || r.cls, r.reason ? m.OPENSHELL_REASON(r.reason) : ""].filter(Boolean).join(" · ")}
										</div>
									</td>
									<td className="px-3 py-2 text-xs">
										<div className="truncate">{r.executable || "—"}</div>
										{r.agent ? <div className="text-stone-500 dark:text-stone-400">{m.OPENSHELL_AGENT(r.agent)}</div> : null}
									</td>
									<td className="px-3 py-2 text-xs">
										<div>{r.policyRule || (r.cls === "config" ? "—" : m.OPENSHELL_NO_RULE)}</div>
										{r.policyEngine ? <div className="text-stone-500 dark:text-stone-400">{r.policyEngine}</div> : null}
									</td>
									<td className="px-3 py-2 text-xs">
										<button type="button" className="text-left text-sky-700 hover:underline dark:text-sky-400" onClick={() => set("sandbox", r.sandboxName || r.sandboxId)}>
											{r.sandboxName || r.sandboxId || "—"}
										</button>
										<div className="text-stone-500 dark:text-stone-400">{r.hostName}</div>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.OPENSHELL_PRIVACY_NOTE}</p>
		</div>
	);
}
