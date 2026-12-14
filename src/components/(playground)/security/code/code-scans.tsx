"use client";

/**
 * SHIELD: Security → Code — every scanned target and its scan history: the
 * counts of each scan over time with its commit and branch, so a team sees
 * whether a target is getting better. The latest scan of a target is the one
 * whose findings and components are kept; it can be opened in Findings or
 * downloaded as CycloneDX.
 */

import { useMemo, useState } from "react";
import { getRequestHeaders } from "@/utils/api";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { CodeScanHistory, CodeScanSummary, CodeTarget } from "@/lib/security/code/types";
import { BODY_ROW, HEAD_ROW, HISTORY_API, LoadState, MUTED, NoScans, TABLE, targetLabel, targetText, useCodeSecurityLoad, when } from "./shared";
import { DownloadCycloneDx } from "./code-components";

// SHIELD: where a running image runs (shield360 scan --cluster). An image
// not seen running for two days is said to be so: it may be gone.
const STALE_MS = 2 * 86_400_000;
export function RunningIn({ runtime, now = Date.now() }: { runtime: NonNullable<CodeTarget["runtime"]>; now?: number }) {
	const m = getMessage();
	const stale = now - new Date(runtime.seenAt).getTime() > STALE_MS;
	const shown = runtime.workloads.slice(0, 3).map((w) => `${w.namespace}/${w.name}`);
	const more = runtime.workloads.length - shown.length;
	return (
		<div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]" data-testid="code-running-in">
			<span
				className={`inline-flex rounded border px-1.5 py-0.5 font-medium ${
					stale ? "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300" : "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300"
				}`}
				title={m.CODE_RUNNING_SEEN(when(runtime.seenAt))}
			>
				{stale ? m.CODE_RUNNING_STALE : m.CODE_RUNNING}
			</span>
			<span className={MUTED}>
				{m.CODE_RUNNING_WHERE(runtime.cluster, runtime.pods, runtime.nodes)} · {shown.join(", ")}
				{more > 0 ? ` ${m.CODE_RUNNING_MORE(more)}` : ""}
			</span>
		</div>
	);
}

const keyOf = (t: { app: string; targetType: string; targetName: string }) => `${t.app}\u0000${t.targetType}\u0000${t.targetName}`;

export function historyUrl(target: CodeTarget | null): string {
	if (!target) return HISTORY_API;
	const p = new URLSearchParams({ app: target.app, targetType: target.targetType, targetName: target.targetName });
	return `${HISTORY_API}?${p.toString()}`;
}

/** Critical and high per scan, oldest left, scaled to the largest. */
function Trend({ scans }: { scans: CodeScanSummary[] }) {
	const m = getMessage();
	const points = [...scans].reverse().slice(-30);
	const max = Math.max(1, ...points.map((s) => s.counts.critical + s.counts.high));
	return (
		<figure className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
			<figcaption className={`mb-2 text-xs ${MUTED}`}>{m.CODE_SECURITY_SCANS_TREND}</figcaption>
			<div className="flex h-16 items-end gap-1" role="img" aria-label={m.CODE_SECURITY_SCANS_TREND}>
				{points.map((s) => {
					const total = s.counts.critical + s.counts.high;
					return (
						<div key={s.id} className="flex w-3 flex-col justify-end" style={{ height: "100%" }} title={`${when(s.createdAt)}: ${m.CODE_SECURITY_SCANS_COUNTS(s.counts)}`}>
							<div className="bg-orange-400 dark:bg-orange-500" style={{ height: `${(s.counts.high / max) * 100}%` }} />
							<div className="bg-red-600 dark:bg-red-500" style={{ height: `${(s.counts.critical / max) * 100}%` }} />
							{total === 0 ? <div className="h-px bg-stone-300 dark:bg-stone-700" /> : null}
						</div>
					);
				})}
			</div>
		</figure>
	);
}

/** SHIELD: removes a target no longer used, after an inline confirmation (never a browser dialog). */
function RemoveTarget({ target, onRemoved }: { target: CodeTarget; onRemoved: () => void }) {
	const m = getMessage();
	const [confirming, setConfirming] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const remove = async () => {
		setBusy(true);
		setError(null);
		try {
			const p = new URLSearchParams({ app: target.app, targetType: target.targetType, targetName: target.targetName });
			const response = await fetch(`${HISTORY_API}?${p.toString()}`, { method: "DELETE", headers: getRequestHeaders({}) });
			if (!response.ok) {
				const body = (await response.json().catch(() => null)) as { err?: string } | null;
				setError(body?.err || m.CODE_TARGET_REMOVE_FAILED);
				return;
			}
			setConfirming(false);
			onRemoved();
		} catch {
			setError(m.CODE_TARGET_REMOVE_FAILED);
		} finally {
			setBusy(false);
		}
	};
	if (!confirming) {
		return (
			<Button size="sm" variant="ghost" onClick={() => setConfirming(true)} data-testid="code-target-remove">
				{m.CODE_TARGET_REMOVE}
			</Button>
		);
	}
	return (
		<div className="mt-2 flex max-w-sm flex-col items-end gap-2 text-left" role="alert">
			<p className="text-xs">{m.CODE_TARGET_REMOVE_CONFIRM(targetText(target))}</p>
			{error ? <p className="text-xs text-red-700 dark:text-red-300">{error}</p> : null}
			<div className="flex gap-2">
				<Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
					{m.CODE_TARGET_REMOVE_CANCEL}
				</Button>
				<Button size="sm" variant="destructive" disabled={busy} onClick={() => void remove()} data-testid="code-target-remove-confirm">
					{busy ? m.CODE_TARGET_REMOVING : m.CODE_TARGET_REMOVE_YES}
				</Button>
			</div>
		</div>
	);
}

export default function CodeScans({ onShowFindings }: { onShowFindings: (scan: CodeScanSummary) => void }) {
	const m = getMessage();
	const [selected, setSelected] = useState<CodeTarget | null>(null);
	const targets = useCodeSecurityLoad<CodeScanHistory>(HISTORY_API);
	const url = useMemo(() => (selected ? historyUrl(selected) : null), [selected]);
	const history = useCodeSecurityLoad<CodeScanHistory>(url);

	if (targets.load.state !== "ready") return <LoadState load={targets.load} pending={targets.pending} onRetry={() => void targets.reload()} />;
	const list = targets.load.data.targets;
	const canManage = targets.load.data.canManage === true;
	if (!list.length) return <NoScans />;

	return (
		<div className="flex flex-col gap-4">
			<section>
				<h3 className="mb-2 text-sm font-medium">{m.CODE_SECURITY_SCANS_TARGETS}</h3>
				<div className={TABLE}>
					<table className="w-full text-left text-sm">
						<thead className={`text-xs ${MUTED}`}>
							<tr className={HEAD_ROW}>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_SCANS_COL_TARGET}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_SCANS_COL_SCANS}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_SCANS_COL_LAST}</th>
								<th className="px-3 py-2" />
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{list.map((t) => (
								<tr key={keyOf(t)} className={`${BODY_ROW} ${selected && keyOf(selected) === keyOf(t) ? "bg-stone-50 dark:bg-stone-800/50" : ""}`}>
									<td className="px-3 py-2 text-xs">
										<button type="button" className="text-left font-medium hover:underline" onClick={() => setSelected(t)}>
											{t.app}
										</button>
										<div className={MUTED}>
											{targetLabel(t.targetType)} {t.targetName}
										</div>
										{t.runtime ? <RunningIn runtime={t.runtime} /> : null}
									</td>
									<td className="px-3 py-2 text-xs tabular-nums">{t.scans}</td>
									<td className="whitespace-nowrap px-3 py-2 text-xs">{when(t.lastScanAt)}</td>
									<td className="px-3 py-2 text-right text-xs">
										{t.latestScanId ? <DownloadCycloneDx scanId={t.latestScanId} /> : null}
										{canManage ? (
											<RemoveTarget
												target={t}
												onRemoved={() => {
													if (selected && keyOf(selected) === keyOf(t)) setSelected(null);
													void targets.reload();
												}}
											/>
										) : null}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</section>

			<section>
				{!selected ? (
					<p className={`text-sm ${MUTED}`}>{m.CODE_SECURITY_SCANS_PICK}</p>
				) : history.load.state !== "ready" ? (
					<LoadState load={history.load} pending={history.pending} onRetry={() => void history.reload()} />
				) : (
					<div className="flex flex-col gap-3">
						<h3 className="text-sm font-medium">{m.CODE_SECURITY_SCANS_HISTORY(targetText(selected))}</h3>
						<Trend scans={history.load.data.scans} />
						<div className={TABLE}>
							<table className="w-full text-left text-sm">
								<thead className={`text-xs ${MUTED}`}>
									<tr className={HEAD_ROW}>
										<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_SCANS_COL_WHEN}</th>
										<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_SCANS_COL_COMMIT}</th>
										<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_SCANS_COL_COUNTS}</th>
										<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_SCANS_COL_OTHER}</th>
										<th className="px-3 py-2" />
									</tr>
								</thead>
								<tbody className="text-stone-800 dark:text-stone-200">
									{history.load.data.scans.map((s) => (
										<tr key={s.id} className={BODY_ROW}>
											<td className="whitespace-nowrap px-3 py-2 text-xs">
												{when(s.createdAt)}
												{s.latest ? <div className="text-emerald-700 dark:text-emerald-300">{m.CODE_SECURITY_SCANS_LATEST}</div> : null}
												{s.truncated ? <div className="text-amber-700 dark:text-amber-300">{m.CODE_SECURITY_SCANS_TRUNCATED}</div> : null}
											</td>
											<td className="px-3 py-2 font-mono text-xs">
												<div>{s.commit ? s.commit.slice(0, 12) : "—"}</div>
												<div className={MUTED}>{s.branch || ""}</div>
											</td>
											<td className="px-3 py-2 text-xs">{m.CODE_SECURITY_SCANS_COUNTS(s.counts)}</td>
											<td className="px-3 py-2 text-xs">{m.CODE_SECURITY_SCANS_OTHER(s.counts)}</td>
											<td className="px-3 py-2 text-right text-xs">
												{s.latest ? (
													<Button size="sm" variant="outline" onClick={() => onShowFindings(s)}>
														{m.CODE_SECURITY_SCANS_SHOW_FINDINGS}
													</Button>
												) : null}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</div>
				)}
			</section>
		</div>
	);
}
