"use client";

// SHIELD: trace compare — Engineering's Traces → Compare: two traces (or a
// trace and its service's typical trace) as one span tree, A on the left and
// B on the right, with added and missing spans, each matched span's duration
// change and where errors appear or go away. Opened from a trace's side panel
// ("Compare with…", ?a=<traceId>).

import { EXPLORE_COMPARE_PATH } from "@/lib/platform/explore/links";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { GitCompare } from "lucide-react";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import type { CompareRow } from "@/lib/platform/traces/compare";
import type { TraceCompare } from "@/lib/platform/traces/funnel-read";

// SHIELD: unified explore — a tab of the Explore screen.
const PATH = EXPLORE_COMPARE_PATH;

const ms = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v >= 1000 ? `${(v / 1000).toLocaleString("en-US", { maximumFractionDigits: 2 })} s` : `${v.toLocaleString("en-US", { maximumFractionDigits: v < 10 ? 2 : 0 })} ms`);
const signed = (v: number | null) => (v === null ? "" : `${v > 0 ? "+" : v < 0 ? "−" : "±"}${ms(Math.abs(v))}`);

const ROW_TONE: Record<CompareRow["status"], string> = {
	same: "",
	changed: "bg-warning-primary/40",
	added: "bg-success-primary/40",
	missing: "bg-error-primary/30",
};

type State = { status: "idle" } | { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: TraceCompare };

function CompareView() {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const a = params.get("a") || "";
	const b = params.get("b") || "";
	const typical = !b && params.get("baseline") !== "trace";
	const [draftA, setDraftA] = useState(a);
	const [draftB, setDraftB] = useState(b);
	const [state, setState] = useState<State>({ status: "idle" });
	const [onlyChanges, setOnlyChanges] = useState(false);

	useEffect(() => {
		setDraftA(a);
		setDraftB(b);
		if (!a) {
			setState({ status: "idle" });
			return;
		}
		const controller = new AbortController();
		setState({ status: "loading" });
		const qs = new URLSearchParams({ a, ...(b ? { b } : { baseline: "typical" }) });
		fetch(`/api/telemetry/traces/compare?${qs.toString()}`, { signal: controller.signal })
			.then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok) throw new Error(typeof json?.err === "string" ? json.err : m.TRACE_COMPARE_FAILED);
				setState({ status: "ready", data: json.data as TraceCompare });
			})
			.catch((err) => {
				if ((err as Error)?.name !== "AbortError") setState({ status: "error", message: err instanceof Error ? err.message : m.TRACE_COMPARE_FAILED });
			});
		return () => controller.abort();
	}, [a, b, m.TRACE_COMPARE_FAILED]);

	const go = (withTypical: boolean) => {
		const qs = new URLSearchParams({ a: draftA.trim(), ...(withTypical || !draftB.trim() ? { baseline: "typical" } : { b: draftB.trim() }) });
		router.push(`${PATH}?${qs.toString()}`);
	};

	const rows = state.status === "ready" ? (onlyChanges ? state.data.rows.filter((r) => r.status !== "same") : state.data.rows) : [];

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader title={m.TRACE_COMPARE_TITLE} description={m.TRACE_COMPARE_DESCRIPTION} icon={<GitCompare className="size-4" />} />
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<form
					className="flex flex-wrap items-end gap-3"
					onSubmit={(e) => {
						e.preventDefault();
						go(false);
					}}
				>
					<Input size="sm" label={m.TRACE_COMPARE_A} value={draftA} onChange={setDraftA} maxLength={64} className="w-80" />
					<Input size="sm" label={m.TRACE_COMPARE_B} placeholder={m.TRACE_COMPARE_B_PLACEHOLDER} value={draftB} onChange={setDraftB} maxLength={64} className="w-80" />
					<Button size="sm" color="primary" type="submit" isDisabled={!draftA.trim()}>
						{m.TRACE_COMPARE_RUN}
					</Button>
					<Button size="sm" color="secondary" isDisabled={!draftA.trim()} onPress={() => go(true)}>
						{m.TRACE_COMPARE_TYPICAL}
					</Button>
				</form>
				{state.status === "idle" ? <p className="text-sm text-tertiary">{m.TRACE_COMPARE_EMPTY}</p> : null}
				{state.status === "loading" ? (
					<div role="status" className="h-48 animate-pulse rounded-xl bg-bg-secondary">
						<span className="sr-only">{m.TRACE_COMPARE_LOADING}</span>
					</div>
				) : null}
				{state.status === "error" ? (
					<p role="alert" className="text-sm text-error-primary">
						{state.message}
					</p>
				) : null}
				{state.status === "ready" ? (
					<>
						<div className="flex flex-wrap items-center gap-2 text-sm">
							{state.data.baseline === "typical" ? (
								<Badge size="sm" color="brand">
									{m.TRACE_COMPARE_TYPICAL_BADGE}
								</Badge>
							) : null}
							<span className="text-tertiary">
								{m.TRACE_COMPARE_SIDE("A", state.data.summary.a.spans, ms(state.data.summary.a.durationMs), state.data.summary.a.errors)} ·{" "}
								{m.TRACE_COMPARE_SIDE("B", state.data.summary.b.spans, ms(state.data.summary.b.durationMs), state.data.summary.b.errors)}
							</span>
							<Badge size="sm" color="success">
								{m.TRACE_COMPARE_ADDED(state.data.summary.added)}
							</Badge>
							<Badge size="sm" color="error">
								{m.TRACE_COMPARE_MISSING(state.data.summary.missing)}
							</Badge>
							<Badge size="sm" color="warning">
								{m.TRACE_COMPARE_CHANGED(state.data.summary.changed)}
							</Badge>
							{state.data.summary.newErrors ? (
								<Badge size="sm" color="error">
									{m.TRACE_COMPARE_NEW_ERRORS(state.data.summary.newErrors)}
								</Badge>
							) : null}
							{state.data.summary.truncated ? (
								<Badge size="sm" color="gray">
									{m.TRACE_COMPARE_TRUNCATED}
								</Badge>
							) : null}
							<label className="ml-auto flex items-center gap-2 text-xs text-tertiary">
								<input type="checkbox" checked={onlyChanges} onChange={(e) => setOnlyChanges(e.target.checked)} />
								{m.TRACE_COMPARE_ONLY_CHANGES}
							</label>
						</div>
						<div className="overflow-x-auto rounded-xl bg-bg-primary ring-1 ring-border-secondary">
							<table className="w-full text-left text-sm">
								<caption className="sr-only">{m.TRACE_COMPARE_TABLE(state.data.a, state.data.b)}</caption>
								<thead className="border-b border-border-secondary text-xs text-tertiary">
									<tr>
										<th scope="col" className="px-3 py-2 font-medium">
											{m.TRACE_COMPARE_COL_SPAN}
										</th>
										<th scope="col" className="px-3 py-2 text-right font-medium">
											{m.TRACE_COMPARE_COL_A}
										</th>
										<th scope="col" className="px-3 py-2 text-right font-medium">
											{m.TRACE_COMPARE_COL_B}
										</th>
										<th scope="col" className="px-3 py-2 text-right font-medium">
											{m.TRACE_COMPARE_COL_DELTA}
										</th>
										<th scope="col" className="px-3 py-2 font-medium">
											{m.TRACE_COMPARE_COL_CHANGE}
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-border-secondary">
									{rows.map((r) => (
										<tr key={r.key} className={ROW_TONE[r.status]}>
											<td className="px-3 py-1.5">
												<span className="block truncate" style={{ paddingLeft: `${Math.min(r.depth, 24) * 0.75}rem` }} title={`${r.service} · ${r.name}`}>
													<span className="text-text-primary">{r.name}</span> <span className="text-xs text-tertiary">{r.service}</span>
												</span>
											</td>
											<td className={`px-3 py-1.5 text-right tabular-nums ${r.a?.error ? "text-error-primary" : ""}`}>{r.a ? ms(r.a.durationMs) : "—"}</td>
											<td className={`px-3 py-1.5 text-right tabular-nums ${r.b?.error ? "text-error-primary" : ""}`}>{r.b ? ms(r.b.durationMs) : "—"}</td>
											<td className="px-3 py-1.5 text-right tabular-nums">{signed(r.deltaMs)}</td>
											<td className="px-3 py-1.5 text-xs">
												{r.errorChange ? m.TRACE_COMPARE_ERROR_CHANGE[r.errorChange] : m.TRACE_COMPARE_STATUS[r.status]}
											</td>
										</tr>
									))}
								</tbody>
							</table>
							{!rows.length ? <p className="p-4 text-sm text-tertiary">{m.TRACE_COMPARE_NO_CHANGES}</p> : null}
						</div>
					</>
				) : null}
			</div>
		</div>
	);
}

export default function TraceComparePage() {
	return (
		<Suspense>
			<CompareView />
		</Suspense>
	);
}
