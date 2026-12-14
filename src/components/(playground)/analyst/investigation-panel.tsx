"use client";

/**
 * The AI analyst's investigation of an alert, under the alert in the inbox:
 * queued, running, done (the finding, its evidence and confidence, and
 * Useful / Noise), skipped with why, or failed — and "Investigate now" for an
 * alert the analyst did not take on its own.
 *
 * The inbox asks for every visible alert's investigation in one request
 * (useInvestigations). A caller whose role does not include the analyst's
 * findings gets a 403 there, and the panels are simply not shown.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { FindingView, InvestigationView } from "@/lib/platform/analyst/types";
import { AlertsApiError, alertsApi, useScopeKey } from "../alerts/parts";
import FindingBody, { ConfidenceBadge } from "./finding-body";
import { useDemoSnapshot } from "../demo/demo-banner";

type State = { available: boolean; canManage: boolean; byAlert: Map<string, InvestigationView> };

const POLL_MS = 20_000;

/** Every listed alert's investigation, refreshed while any is queued or running. */
export function useInvestigations(alertIds: string[]): [State, (view: InvestigationView) => void, () => void] {
	const scopeKey = useScopeKey();
	const key = alertIds.join(",");
	const [state, setState] = useState<State>({ available: false, canManage: false, byAlert: new Map() });
	const latest = useRef(0);

	const load = useCallback(() => {
		if (!key || scopeKey === null) return;
		const id = ++latest.current;
		alertsApi<{ items: InvestigationView[]; canManage: boolean }>(`/api/analyst/investigations?alertIds=${encodeURIComponent(key)}`)
			.then((data) => {
				if (id !== latest.current) return;
				setState({ available: true, canManage: data.canManage, byAlert: new Map(data.items.map((i) => [i.alertId, i])) });
			})
			.catch((err: unknown) => {
				if (id !== latest.current) return;
				// Not allowed, or the analyst's tables are not there yet: no panels, nothing to say.
				if (err instanceof AlertsApiError && (err.status === 403 || err.status === 401 || err.status === 404)) {
					setState({ available: false, canManage: false, byAlert: new Map() });
				}
			});
	}, [key, scopeKey]);

	useEffect(() => {
		load();
	}, [load]);

	const busy = Array.from(state.byAlert.values()).some((i) => i.status === "pending" || i.status === "running");
	useEffect(() => {
		if (!busy) return;
		const timer = setInterval(load, POLL_MS);
		return () => clearInterval(timer);
	}, [busy, load]);

	const update = useCallback((view: InvestigationView) => {
		setState((current) => {
			const byAlert = new Map(current.byAlert);
			byAlert.set(view.alertId, view);
			return { ...current, byAlert };
		});
	}, []);

	return [state, update, load];
}

function reasonText(view: InvestigationView): string {
	const m = getMessage();
	if (view.status === "none") return m.ANALYST_INVESTIGATION_NONE;
	return view.reason ? m.ANALYST_REASON_LABELS[view.reason] : m.ANALYST_REASON_LABELS.error;
}

export default function InvestigationPanel({
	view,
	canManage,
	onChange,
}: {
	view: InvestigationView;
	canManage: boolean;
	onChange: (view: InvestigationView) => void;
}) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	// SHIELD: demo — the analyst is paused in the read-only demo (it calls a
	// paid model), so "not investigated" on every alert says nothing useful.
	const inDemo = Boolean(useDemoSnapshot());

	const investigateNow = async () => {
		setBusy(true);
		try {
			const { investigation } = await alertsApi<{ investigation: InvestigationView | null }>("/api/analyst/investigations", {
				method: "POST",
				body: JSON.stringify({ alertId: view.alertId }),
			});
			if (investigation) onChange(investigation);
			toast.success(m.ANALYST_INVESTIGATION_REQUESTED);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ANALYST_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const onFinding = (finding: FindingView) => onChange({ ...view, finding });
	if (inDemo && view.status === "none") return null;

	const frame = "rounded-md border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-600 dark:border-stone-800 dark:bg-stone-950/60 dark:text-stone-300";
	const label = (
		<span className="inline-flex items-center gap-1.5 font-medium text-stone-800 dark:text-stone-200">
			<Sparkles className="h-3.5 w-3.5" aria-hidden />
			{m.ANALYST_INVESTIGATION}
		</span>
	);

	if (view.status === "pending" || view.status === "running") {
		return (
			<div className={`${frame} flex items-center gap-2`} role="status">
				{label}
				<Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
				<span>{view.status === "running" ? m.ANALYST_INVESTIGATION_RUNNING : m.ANALYST_INVESTIGATION_PENDING}</span>
			</div>
		);
	}

	if (view.status === "done" && view.finding) {
		return (
			<div className={frame}>
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((v) => !v)}
					className="flex w-full items-center gap-2 rounded-xs text-left outline-hidden focus-visible:ring-2 focus-visible:ring-sky-500"
				>
					{open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
					{label}
					<ConfidenceBadge confidence={view.finding.confidence} />
					<span className="truncate">{open ? null : view.reason === "grouped" ? m.ANALYST_INVESTIGATION_GROUPED_HINT : m.ANALYST_INVESTIGATION_READY_HINT}</span>
				</button>
				{open ? (
					<div className="mt-3">
						<FindingBody finding={view.finding} canManage={canManage} onChange={onFinding} />
					</div>
				) : null}
			</div>
		);
	}

	// none, skipped or failed: say why, and offer to run it.
	return (
		<div className={`${frame} flex flex-wrap items-center justify-between gap-2`}>
			<span className="flex flex-wrap items-center gap-2">
				{label}
				<span>{view.status === "failed" ? m.ANALYST_INVESTIGATION_FAILED(reasonText(view)) : reasonText(view)}</span>
			</span>
			{canManage && view.reason !== "no_model" ? (
				<Button size="sm" variant="outline" onClick={investigateNow} disabled={busy}>
					{busy ? m.ANALYST_INVESTIGATE_NOW_BUSY : m.ANALYST_INVESTIGATE_NOW}
				</Button>
			) : null}
		</div>
	);
}

/** The inbox's alert ids, memoised so the request only changes when the list does. */
export function useAlertIds(alerts: { id: string }[]): string[] {
	const key = alerts.map((a) => a.id).join(",");
	// The server answers at most 100 at a time; the newest are the ones on screen first.
	return useMemo(() => (key ? key.split(",").slice(0, 100) : []), [key]);
}
