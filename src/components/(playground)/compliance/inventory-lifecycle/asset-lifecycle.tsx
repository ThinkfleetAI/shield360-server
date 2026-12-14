"use client";

/**
 * SHIELD: inventory lifecycle on an asset's page — its state, what changed
 * against the accepted baseline (field by field), the reviewer's actions
 * (accept a change, retire a vanished asset) and the asset's history.
 */

import { useCallback, useEffect } from "react";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/(playground)/compliance/parts";
import { LifecycleBadge } from "@/components/(playground)/compliance/inventory-lifecycle/lifecycle-badge";
import getMessage from "@/constants/messages";
import type { AttributeDiff, ChangeView, LifecycleView } from "@/lib/platform/governance/inventory/lifecycle/model";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import { vendorName } from "@/lib/platform/governance/inventory/display";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type Payload = { key: string; lifecycle: LifecycleView | null; timeline: ChangeView[]; canManage: boolean };

const TOAST_ID = "ai-inventory-lifecycle";

function Values({ values, tone }: { values: string[]; tone: "added" | "removed" }) {
	const m = getMessage();
	if (!values.length) return <span className="text-stone-400 dark:text-stone-500">—</span>;
	const cls = tone === "added" ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 line-through dark:text-red-300";
	return (
		<ul className="flex flex-wrap gap-x-2 gap-y-0.5">
			{values.map((v) => (
				<li key={v} className={`font-mono text-xs ${cls}`} aria-label={tone === "added" ? m.INVENTORY_LIFECYCLE_ADDED_VALUE(v) : m.INVENTORY_LIFECYCLE_REMOVED_VALUE(v)}>
					{v}
				</li>
			))}
		</ul>
	);
}

function DiffTable({ diff }: { diff: AttributeDiff[] }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_LIFECYCLE_COL_FIELD}</th>
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_LIFECYCLE_COL_REMOVED}</th>
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_LIFECYCLE_COL_ADDED}</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{diff.map((d) => (
						<tr key={d.field} className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
							<td className="py-2 pr-3">{m.INVENTORY_LIFECYCLE_FIELD_LABELS[d.field] || d.field}</td>
							<td className="py-2 pr-3">
								<Values values={d.removed} tone="removed" />
							</td>
							<td className="py-2 pr-3">
								<Values values={d.added} tone="added" />
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function Current({ lifecycle }: { lifecycle: LifecycleView }) {
	const m = getMessage();
	const fields = Object.entries(lifecycle.current).filter(([, values]) => values.length);
	if (!fields.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_NO_ATTRIBUTES}</p>;
	return (
		<dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
			{fields.map(([field, values]) => (
				<div key={field}>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_FIELD_LABELS[field] || field}</dt>
					{/* SHIELD: a vendor by its name ("Perplexity"), not its id. */}
					<dd className="mt-0.5 wrap-break-word font-mono text-xs text-stone-800 dark:text-stone-200">{(field === "vendor" ? values.map(vendorName) : values).join(", ")}</dd>
				</div>
			))}
		</dl>
	);
}

export function LifecycleTimeline({ timeline }: { timeline: ChangeView[] }) {
	const m = getMessage();
	if (!timeline.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_TIMELINE_EMPTY}</p>;
	return (
		<ol className="space-y-2 border-l border-stone-200 pl-4 dark:border-stone-800">
			{timeline.map((c, i) => (
				<li key={`${c.day}-${c.kind}-${i}`} className="text-sm">
					<div className="text-xs tabular-nums text-stone-500 dark:text-stone-400">{formatDateTime(c.day, { dateStyle: "medium" })}</div>
					<div className="text-stone-800 dark:text-stone-200">{m.INVENTORY_LIFECYCLE_CHANGE_TEXT(c.kind, c.fromState ? m.INVENTORY_LIFECYCLE_STATE_LABELS[c.fromState] : "", c.toState ? m.INVENTORY_LIFECYCLE_STATE_LABELS[c.toState] : "")}</div>
					{c.kind === "changed" && c.fromFingerprint && c.toFingerprint ? (
						<div className="font-mono text-xs text-stone-500 dark:text-stone-400">
							{c.fromFingerprint} → {c.toFingerprint}
						</div>
					) : null}
				</li>
			))}
		</ol>
	);
}

export default function AssetLifecycle({ assetKey }: { assetKey: string }) {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading, reset } = useFetchWrapper<Payload>();
	const { fireRequest: act, isLoading: acting } = useFetchWrapper<{ lifecycle: LifecycleView }>();

	const load = useCallback(() => {
		if (!assetKey) return;
		fireRequest({ requestType: "GET", url: `/api/governance/inventory/lifecycle?key=${encodeURIComponent(assetKey)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [assetKey]);

	// The lifecycle belongs to the environment: load again when it changes.
	useEffect(() => {
		if (pingStatus !== "success") return;
		reset();
		load();
		// reset is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [load, pingStatus, projectId, environment]);

	const payload = data as Payload | null;
	const lifecycle = payload?.lifecycle ?? null;

	const run = (action: "accept" | "retire") => {
		if (!lifecycle) return;
		toast.loading(m.SAVING, { id: TOAST_ID });
		act({
			requestType: "POST",
			url: "/api/governance/inventory/lifecycle",
			responseDataKey: "data",
			body: JSON.stringify({ key: assetKey, action, ...(action === "accept" ? { fingerprint: lifecycle.currentFingerprint } : {}) }),
			successCb: () => {
				toast.success(action === "accept" ? m.INVENTORY_LIFECYCLE_ACCEPTED : m.INVENTORY_LIFECYCLE_RETIRED, { id: TOAST_ID });
				load();
			},
			failureCb: (err?: string) => {
				toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID });
				// A 409 means the asset moved since it was shown: show what it is now.
				load();
			},
		});
	};

	let body: React.ReactNode;
	if (!isFetched && isLoading) body = <p className="text-sm text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_LOADING}</p>;
	else if (error && !payload) body = (
		<div className="text-sm text-red-700 dark:text-red-300">
			<p>{typeof error === "string" ? error : m.INVENTORY_LIFECYCLE_LOAD_FAILED}</p>
			<Button size="sm" variant="outline" className="mt-2" onClick={load}>
				{m.INVENTORY_RETRY}
			</Button>
		</div>
	);
	else if (!lifecycle) body = <p className="text-sm text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_NOT_TRACKED_YET}</p>;
	else {
		const canAccept = lifecycle.state === "new" || lifecycle.state === "changed";
		const canRetire = lifecycle.state === "vanished" || lifecycle.state === "unknown";
		body = (
			<div className="flex flex-col gap-4">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="flex flex-col gap-1">
						<LifecycleBadge state={lifecycle.state} />
						<p className="max-w-2xl text-sm text-stone-600 dark:text-stone-300">{m.INVENTORY_LIFECYCLE_STATE_HINTS[lifecycle.state]}</p>
					</div>
					{payload?.canManage && (canAccept || canRetire) ? (
						<div className="flex gap-2">
							{canAccept ? (
								<Button size="sm" onClick={() => run("accept")} disabled={acting}>
									{lifecycle.state === "new" ? m.INVENTORY_LIFECYCLE_ACCEPT_NEW : m.INVENTORY_LIFECYCLE_ACCEPT_CHANGE}
								</Button>
							) : null}
							{canRetire ? (
								<Button size="sm" variant="outline" onClick={() => run("retire")} disabled={acting}>
									{m.INVENTORY_LIFECYCLE_RETIRE}
								</Button>
							) : null}
						</div>
					) : null}
				</div>
				{!payload?.canManage && (canAccept || canRetire) ? (
					<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
						<Lock className="h-3.5 w-3.5" />
						{m.INVENTORY_LIFECYCLE_READ_ONLY}
					</p>
				) : null}
				<dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_FIRST_OBSERVED}</dt>
						<dd className="mt-0.5 text-sm text-stone-900 dark:text-stone-100">{formatDateTime(lifecycle.firstObservedAt)}</dd>
					</div>
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_LAST_OBSERVED}</dt>
						<dd className="mt-0.5 text-sm text-stone-900 dark:text-stone-100">{formatDateTime(lifecycle.lastObservedAt)}</dd>
					</div>
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_ACCEPTED_AT}</dt>
						<dd className="mt-0.5 text-sm text-stone-900 dark:text-stone-100">{lifecycle.acceptedAt ? formatDateTime(lifecycle.acceptedAt) : m.INVENTORY_LIFECYCLE_NEVER}</dd>
					</div>
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_FINGERPRINT}</dt>
						<dd className="mt-0.5 font-mono text-xs text-stone-900 dark:text-stone-100">{lifecycle.currentFingerprint}</dd>
					</div>
				</dl>
				{lifecycle.diff.length ? (
					<div>
						<h3 className="mb-2 text-xs font-semibold text-stone-700 dark:text-stone-300">{m.INVENTORY_LIFECYCLE_DIFF_TITLE(formatDateTime(lifecycle.changedAt))}</h3>
						<DiffTable diff={lifecycle.diff} />
					</div>
				) : null}
				<div>
					<h3 className="mb-2 text-xs font-semibold text-stone-700 dark:text-stone-300">{m.INVENTORY_LIFECYCLE_CURRENT_TITLE}</h3>
					<Current lifecycle={lifecycle} />
				</div>
			</div>
		);
	}

	return (
		<div className="grid gap-4 lg:grid-cols-3">
			<div className="lg:col-span-2">
				<Panel title={m.INVENTORY_LIFECYCLE_TITLE}>{body}</Panel>
			</div>
			<Panel title={m.INVENTORY_LIFECYCLE_TIMELINE_TITLE}>
				{!isFetched && isLoading ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_LOADING}</p>
				) : error && !payload ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">—</p>
				) : (
					<LifecycleTimeline timeline={payload?.timeline ?? []} />
				)}
			</Panel>
		</div>
	);
}
