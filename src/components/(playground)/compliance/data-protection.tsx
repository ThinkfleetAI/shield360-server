"use client";

/**
 * Compliance → Data protection.
 *
 * Every time a guard stopped or removed sensitive data before it reached a
 * model: in a coding agent on someone's computer, or in an app using the SDK.
 * The screen answers what a reviewer asks — how often, what kind of data, who,
 * where, and what happened to it — and exports the same events as evidence.
 *
 * Values are shown as a type and a keyed fingerprint (`[api_key:fp_3f9c2a1b]`,
 * never any character of the value), with the vault secret they match, and
 * the fingerprint finds every other event with the same value. The
 * full value was never collected.
 */

import { useNarrowToBucket } from "@/components/charts/narrow-bucket";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { clientLabel, kindLabel, OutcomeBadge, outcomeLabel, sourceLabel, targetLabel } from "@/components/(playground)/compliance/labels";
import getMessage from "@/constants/messages";
import GuardEventDetailSheet from "@/components/(playground)/compliance/guard-event-detail";
import AppPicker, { linkedApp } from "@/components/(playground)/security/app-picker";
import EntityLink from "@/components/(playground)/collector/entity-link";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { GuardEventRow, GuardEventsReport } from "@/lib/platform/compliance/guard-events";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const ALL = "__all__";

const SERIES = { blocked: "#dc2626", redacted: "#d97706", warned: "#a8a29e", warnedSent: "#ea580c" };

function FilterSelect({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: string;
	options: { value: string; label: string }[];
	onChange: (value: string) => void;
}) {
	return (
		<Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
			<SelectTrigger className="h-8 w-[170px] text-xs" aria-label={label}>
				<SelectValue placeholder={label} />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={ALL}>{`All ${label.toLowerCase()}`}</SelectItem>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

type Filters = { source: string; kind: string; userName: string; hostName: string; client: string; app: string; fingerprint: string };
const NO_FILTERS: Filters = { source: "", kind: "", userName: "", hostName: "", client: "", app: "", fingerprint: "" };
// SHIELD: the outcome filter lives in the URL (?outcome=), so Home and alerts can link to it; it names no person or value.
const OUTCOMES = ["blocked", "redacted", "warned", "warned-sent", "allowed"];

function EventsTable({ rows, onPick, onOpen }: { rows: GuardEventRow[]; onPick: (key: keyof Filters, value: string) => void; onOpen: (id: string) => void }) {
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">No events match.</p>;
	const m = getMessage();
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="py-2 pr-3 font-medium">When</th>
						<th className="py-2 pr-3 font-medium">Outcome</th>
						<th className="py-2 pr-3 font-medium">Data found</th>
						<th className="py-2 pr-3 font-medium">Where</th>
						<th className="py-2 pr-3 font-medium">Person</th>
						<th className="py-2 pr-3 font-medium">Computer</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{rows.map((r) => (
						<tr
							key={r.eventId}
							onClick={() => onOpen(r.eventId)}
							className="cursor-pointer border-b border-stone-100 align-top last:border-0 hover:bg-stone-50 dark:border-stone-800/60 dark:hover:bg-stone-800/40"
						>
							<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{formatDateTime(r.occurredAt)}</td>
							<td className="py-2 pr-3">
								<OutcomeBadge value={r.outcome} />
							</td>
							<td className="py-2 pr-3">
								<div className="flex flex-wrap gap-1">
									{r.kinds.length
										? r.kinds.map((k) => (
												<button
													key={k}
													type="button"
													onClick={(event) => { event.stopPropagation(); onPick("kind", k); }}
													className="rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700"
												>
													{kindLabel(k)}
												</button>
											))
										: "—"}
								</div>
								{r.findings.length ? (
									<div className="mt-1 flex flex-wrap gap-1">
										{r.findings.slice(0, 3).map((f, i) => (
											<code key={`${f.kind}-${i}`} className="text-xs text-stone-500 dark:text-stone-400" title={f.vaultRef ? `${m.CREDENTIAL_VAULT_REF_LABEL}: ${f.vaultRef.name}` : undefined}>
												{f.masked}
												{f.vaultRef ? ` · ${f.vaultRef.name}` : ""}
											</code>
										))}
										{r.findings.length > 3 ? <span className="text-xs text-stone-500">+{r.findings.length - 3}</span> : null}
									</div>
								) : null}
								{r.subject ? <div className="mt-1 max-w-md truncate font-mono text-xs text-stone-500 dark:text-stone-400">{r.subject}</div> : null}
							</td>
							<td className="py-2 pr-3">
								<button type="button" onClick={(event) => { event.stopPropagation(); onPick("client", r.client); }} className="hover:underline">
									{clientLabel(r.client)}
								</button>
								<div className="text-xs text-stone-500 dark:text-stone-400">
									{sourceLabel(r.source)}
									{r.target ? ` · ${targetLabel(r.target)}` : ""}
									{r.tool ? ` · ${r.tool}` : ""}
								</div>
							</td>
							<td className="py-2 pr-3">
								<EntityLink kind="person" name={r.userName} isolate />
							</td>
							<td className="py-2 pr-3">
								<EntityLink kind="computer" name={r.hostName} isolate />
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function DataProtection() {
	// SHIELD: drill-down (drill3) — a trend bar narrows the shared time range to its bucket.
	const narrowToBucket = useNarrowToBucket();
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<GuardEventsReport>();
	const router = useRouter();
	const searchParams = useSearchParams();
	const [localFilters, setFilters] = useState<Filters>(NO_FILTERS);
	const [opened, setOpened] = useState<string | null>(null);
	// SHIELD: Share the outcome without putting actor names or evidence into the URL.
	const requestedOutcome = searchParams.get("outcome");
	const outcome = OUTCOMES.includes(requestedOutcome ?? "") ? (requestedOutcome as string) : "";
	const hasFilters = Boolean(outcome) || Object.values(localFilters).some(Boolean);

	const updateOutcome = (value: string) => {
		const params = new URLSearchParams(searchParams.toString());
		if (value) params.set("outcome", value);
		else params.delete("outcome");
		const query = params.toString();
		router.replace(`/compliance/data-protection${query ? `?${query}` : ""}`, { scroll: false });
	};

	// An alert links here with ?event=<id>: open that event.
	useEffect(() => {
		const search = new URLSearchParams(window.location.search);
		const linked = search.get("event");
		if (linked && /^[A-Za-z0-9_-]{1,64}$/.test(linked)) setOpened(linked);
		// SHIELD: unified violations — "every event with this value" from Policies → Violations.
		const fingerprint = search.get("fingerprint");
		if (fingerprint && /^[0-9a-f]{16}$/.test(fingerprint)) setFilters((current) => ({ ...current, fingerprint }));
		// SHIELD: security per app — an app's Security tab links here with ?app=<service.name>.
		const app = linkedApp();
		if (app) setFilters((current) => ({ ...current, app }));
	}, []);

	const body = useCallback(
		() => {
			const scoped = Object.fromEntries(Object.entries({ ...localFilters, outcome }).filter(([, v]) => v));
			return JSON.stringify({ ...getFilterParamsForDashboard(filter), ...scoped });
		},
		[filter, localFilters, outcome]
	);

	useEffect(() => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		fireRequest({ body: body(), requestType: "POST", url: "/api/compliance/guard-events", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [body, filter, pingStatus]);

	const pick = (key: keyof Filters, value: string) =>
		setFilters((current) => ({ ...current, [key]: current[key] === value ? "" : value }));

	const [exporting, setExporting] = useState(false);
	const exportCsv = async () => {
		setExporting(true);
		try {
			const response = await fetch("/api/compliance/guard-events/export", {
				method: "POST",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: body(),
			});
			if (!response.ok) throw new Error(String(response.status));
			const blob = await response.blob();
			const filename =
				/filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] ||
				"shield360-data-protection.csv";
			const url = URL.createObjectURL(blob);
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download = filename;
			anchor.click();
			URL.revokeObjectURL(url);
		} catch {
			toast.error("The export failed. Try again.", { id: "guard-export" });
		} finally {
			setExporting(false);
		}
	};

	if (pingStatus !== "success" || (!isFetched && isLoading)) {
		return <IntermediateState type="loading" />;
	}
	if (error) return <p className="text-sm text-red-600 dark:text-red-400">The report could not be loaded. Try again.</p>;

	const report = data as GuardEventsReport | undefined;
	const s = report?.summary;
	const active = Object.entries(localFilters).filter(([, v]) => v) as [keyof Filters, string][];
	const activeLabel = (key: keyof Filters, value: string) =>
		key === "fingerprint" ? `Same value (${value.slice(0, 6)}…)` : key === "kind" ? kindLabel(value) : key === "client" ? clientLabel(value) : key === "source" ? sourceLabel(value) : value;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<FilterSelect
					label={m.GUARD_EVENTS_OUTCOMES_LABEL}
					value={outcome}
					options={[
						{ value: "blocked", label: m.GUARD_EVENTS_OUTCOME_BLOCKED },
						{ value: "redacted", label: m.GUARD_EVENTS_OUTCOME_REDACTED },
						{ value: "warned", label: m.GUARD_EVENTS_OUTCOME_WARNED },
						{ value: "warned-sent", label: m.GUARD_EVENTS_OUTCOME_WARNED_SENT },
						{ value: "allowed", label: m.GUARD_EVENTS_OUTCOME_ALLOWED },
					]}
					onChange={updateOutcome}
				/>
				<FilterSelect
					label={m.GUARD_EVENTS_SOURCES_LABEL}
					value={localFilters.source}
					options={[
						{ value: "coding_agent", label: m.GUARD_EVENTS_SOURCES_CODING_AGENT },
						{ value: "sdk", label: m.GUARD_EVENTS_SOURCES_SDK },
						{ value: "extension", label: m.GUARD_EVENTS_SOURCES_EXTENSION },
						{ value: "proxy", label: m.GUARD_EVENTS_SOURCES_PROXY },
					]}
					onChange={(v) => setFilters((f) => ({ ...f, source: v }))}
				/>
				<AppPicker value={localFilters.app} onChange={(app) => setFilters((f) => ({ ...f, app }))} />
				{active
					.filter(([key]) => key !== "source" && key !== "app")
					.map(([key, value]) => (
						<button
							key={key}
							type="button"
							onClick={() => pick(key, value)}
							className="inline-flex items-center gap-1 rounded-full border border-stone-300 px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
						>
							{activeLabel(key, value)}
							<X className="h-3 w-3" />
						</button>
					))}
				{hasFilters && (
					<Button size="sm" variant="ghost" onClick={() => {
						setFilters(NO_FILTERS);
						if (outcome) updateOutcome("");
					}}>
						{m.DATA_PROTECTION_CLEAR_FILTERS}
					</Button>
				)}
				<div className="ml-auto">
					<Button size="sm" variant="outline" onClick={exportCsv} disabled={exporting || isLoading || !s?.events}>
						<Download className="mr-1.5 h-3.5 w-3.5" />
						{exporting ? "Exporting…" : "Export evidence (CSV)"}
					</Button>
				</div>
			</div>

			<div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
				<Tile label="Events" value={s?.events || 0} />
				<Tile label="Blocked" value={s?.blocked || 0} hint="Never sent" tone="text-red-600 dark:text-red-400" />
				<Tile label="Redacted" value={s?.redacted || 0} hint="Sent with the data removed" tone="text-amber-600 dark:text-amber-400" />
				<Tile label="Warned" value={s?.warned || 0} hint="Sent, and recorded" />
				<Tile label={m.GUARD_EVENTS_OUTCOME_WARNED_SENT} value={s?.warnedSent || 0} hint={m.GUARD_EVENTS_SENT_ANYWAY_HINT} tone="text-orange-600 dark:text-orange-400" />
				{/* SHIELD: security per app — an app's records carry its servers' host and user, not people's: not counted. */}
				{localFilters.app ? null : (
					<>
						<Tile label="People" value={s?.people || 0} />
						<Tile label="Computers and apps" value={(s?.computers || 0) + (s?.apps || 0)} />
					</>
				)}
			</div>

			{!s?.events ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<ShieldCheck className="mx-auto h-8 w-8 text-emerald-600 dark:text-emerald-400" />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">
						{hasFilters ? m.DATA_PROTECTION_NO_MATCHES : "Nothing was stopped in this period."}
					</p>
					<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">
						{hasFilters ? m.DATA_PROTECTION_ADJUST_FILTERS : <>
							Events appear here when a guard blocks, redacts or warns about sensitive data: in coding agents,
							once &ldquo;Sensitive data in coding agents&rdquo; is on in the{" "}
							<Link href="/compliance/policies?tab=sensitive-data" className="underline">
								enforcement policy
							</Link>
							; in apps, when the SDK is given a Shield360 URL and API key.
						</>}
					</p>
				</div>
			) : (
				<>
					<Panel
						title="Events"
						actions={
							report?.truncated ? (
								<span className="text-xs text-stone-500 dark:text-stone-400">Latest 200 shown; the export has every event.</span>
							) : undefined
						}
					>
						<EventsTable rows={report?.events || []} onPick={pick} onOpen={setOpened} />
					</Panel>

					<Panel title="Over time">
						<div className="h-56">
							<ResponsiveContainer width="100%" height="100%">
								<BarChart data={report?.trend || []} className="cursor-pointer" onClick={narrowToBucket((report?.trend || []).map((t) => t.bucket))}>
									<CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
									<XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
									<YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={32} />
									<Tooltip />
									<Legend wrapperStyle={{ fontSize: 12 }} />
									<Bar dataKey="blocked" name="Blocked" stackId="a" fill={SERIES.blocked} />
									<Bar dataKey="redacted" name="Redacted" stackId="a" fill={SERIES.redacted} />
									<Bar dataKey="warned" name="Warned" stackId="a" fill={SERIES.warned} />
									<Bar dataKey="warnedSent" name={m.GUARD_EVENTS_OUTCOME_WARNED_SENT} stackId="a" fill={SERIES.warnedSent} />
								</BarChart>
							</ResponsiveContainer>
						</div>
					</Panel>

					<div className="grid gap-4 lg:grid-cols-3">
						<Panel title="Kinds of data">
							<ul className="space-y-1.5 text-sm">
								{(report?.byKind || []).map((k) => (
									<li key={k.kind} className="flex items-center justify-between gap-2">
										<button type="button" onClick={() => pick("kind", k.kind)} className="truncate text-left text-stone-800 hover:underline dark:text-stone-200">
											{kindLabel(k.kind)}
										</button>
										<span className="tabular-nums text-stone-500 dark:text-stone-400">
											{k.events.toLocaleString()}
											{k.blocked ? <span className="ml-1 text-red-600 dark:text-red-400">({k.blocked} blocked)</span> : null}
										</span>
									</li>
								))}
							</ul>
						</Panel>
						{localFilters.app ? null : <Panel title="People">
							<ul className="space-y-1.5 text-sm">
								{(report?.byPerson || []).map((p) => (
									<li key={p.userName} className="flex items-center justify-between gap-2">
										<button type="button" onClick={() => pick("userName", p.userName)} className="truncate text-left text-stone-800 hover:underline dark:text-stone-200">
											{p.userName}
										</button>
										<span className="tabular-nums text-stone-500 dark:text-stone-400">{p.events.toLocaleString()}</span>
									</li>
								))}
								{!report?.byPerson.length ? <li className="text-stone-500 dark:text-stone-400">No named people.</li> : null}
							</ul>
						</Panel>}
						<Panel title="Tools and apps">
							<ul className="space-y-1.5 text-sm">
								{(report?.byClient || []).map((c) => (
									<li key={`${c.source}:${c.client}`} className="flex items-center justify-between gap-2">
										<button type="button" onClick={() => pick("client", c.client)} className="truncate text-left text-stone-800 hover:underline dark:text-stone-200">
											{clientLabel(c.client)}
											<span className="ml-1 text-xs text-stone-500 dark:text-stone-400">{sourceLabel(c.source)}</span>
										</button>
										<span className="tabular-nums text-stone-500 dark:text-stone-400">{c.events.toLocaleString()}</span>
									</li>
								))}
							</ul>
						</Panel>
					</div>
				</>
			)}

			<GuardEventDetailSheet
				eventId={opened}
				onClose={() => setOpened(null)}
				onOpen={setOpened}
				onFingerprint={(fingerprint) => {
					setOpened(null);
					setFilters((current) => ({ ...current, fingerprint }));
				}}
			/>

			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.CREDENTIAL_NOTHING_KEPT_NOTE} Click an event for its details. Events are kept for seven years. Sensitive data
				found by scanning stored content is under{" "}
				<Link href="/sensitive-data" className="underline">
					Sensitive data
				</Link>
				.
			</p>
		</div>
	);
}
