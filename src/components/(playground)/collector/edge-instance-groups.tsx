"use client";

/**
 * SHIELD: Edge instances page — the Instances tab. One card per deployment
 * (instances with the same name): how many pods run, their versions, worst
 * health, last heartbeat and totals, the routes once, the live pods on
 * demand, and the dead pods folded under "Old instances". "Clear old
 * instances" revokes the environment's instances silent for over a day. The
 * routes authorize and scope; this only shows and asks.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Eraser, Loader2, Server, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { formatDateTime } from "@/utils/date";
import type { EdgeInstanceRow, EdgeRoute } from "@/lib/platform/edge/store";
import { countClearableEdgeInstances, EDGE_CLEAR_AFTER_HOURS, groupEdgeInstances, type EdgeInstanceGroup } from "@/lib/platform/edge/instance-groups";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const ROUTES_SHOWN = 8;

const STATUS_TONE: Record<string, string> = {
	active: "border-emerald-200 text-emerald-700 dark:border-emerald-900 dark:text-emerald-400",
	stale: "border-amber-200 text-amber-700 dark:border-amber-900 dark:text-amber-400",
	never: "border-stone-200 text-stone-600 dark:border-stone-800 dark:text-stone-400",
	revoked: "border-stone-200 text-stone-500 line-through dark:border-stone-800 dark:text-stone-500",
};
const HEALTH_TONE: Record<string, string> = {
	ok: "border-emerald-200 text-emerald-700 dark:border-emerald-900 dark:text-emerald-400",
	degraded: "border-red-200 text-red-700 dark:border-red-900 dark:text-red-400",
	unknown: "border-stone-200 text-stone-600 dark:border-stone-800 dark:text-stone-400",
};

function RouteChips({ routes }: { routes: EdgeRoute[] }) {
	const m = getMessage();
	const [all, setAll] = useState(false);
	const shown = all ? routes : routes.slice(0, ROUTES_SHOWN);
	const more = routes.length - shown.length;
	if (routes.length === 0) return null;
	return (
		<div className="space-y-1">
			<p className={MUTED}>{m.EDGE_GROUP_ROUTES(routes.length)}</p>
			<ul className="flex flex-wrap gap-1">
				{shown.map((r) => (
					<li key={r.name}>
						<Badge variant="outline" className="gap-1 font-mono text-[11px] font-normal">
							{r.name}
							{r.ai && <span className="font-sans text-stone-500 dark:text-stone-400">· {m.EDGE_ROUTE_AI(r.vendor || "")}</span>}
						</Badge>
					</li>
				))}
				{(more > 0 || all) && routes.length > ROUTES_SHOWN && (
					<li>
						<button type="button" onClick={() => setAll(!all)} className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-stone-600 underline-offset-2 hover:underline dark:text-stone-300">
							{all ? m.EDGE_GROUP_ROUTES_FEWER : m.EDGE_GROUP_ROUTES_MORE(more)}
						</button>
					</li>
				)}
			</ul>
		</div>
	);
}

function PodRow({ pod, disabled, revoking, onRevoke }: { pod: EdgeInstanceRow; disabled: boolean; revoking: boolean; onRevoke: (id: string) => void }) {
	const m = getMessage();
	return (
		<li className="flex flex-wrap items-start justify-between gap-3 py-2">
			<div className="min-w-0 space-y-0.5">
				<div className="flex flex-wrap items-center gap-2">
					<code className="font-mono text-xs text-stone-700 dark:text-stone-300">{pod.id}</code>
					<Badge variant="outline" className={`font-normal ${STATUS_TONE[pod.status] || ""}`}>
						{m.EDGE_STATUS[pod.status] || pod.status}
					</Badge>
					{pod.status === "active" && (
						<Badge variant="outline" className={`font-normal ${HEALTH_TONE[pod.health] || HEALTH_TONE.unknown}`}>
							{m.EDGE_HEALTH[pod.health] || pod.health}
						</Badge>
					)}
				</div>
				<p className={MUTED}>
					{m.EDGE_POD_SUMMARY(pod.version || "-", pod.lastSeenAt ? formatDateTime(pod.lastSeenAt) : m.EDGE_NEVER_SEEN)} · {m.EDGE_POD_ENROLLED(formatDateTime(pod.enrolledAt))}
				</p>
				{(pod.counters.requests ?? 0) > 0 && <p className={MUTED}>{m.EDGE_INSTANCE_COUNTERS(pod.counters.requests ?? 0, pod.counters.blocked ?? 0, pod.counters.aiRequests ?? 0)}</p>}
			</div>
			{pod.status !== "revoked" && (
				<Button size="sm" variant="outline" disabled={disabled || revoking} onClick={() => onRevoke(pod.id)}>
					<Trash2 className="mr-1.5 size-3.5" />
					{m.EDGE_REVOKE}
				</Button>
			)}
		</li>
	);
}

function GroupCard({ group, disabled, revoking, onRevoke }: { group: EdgeInstanceGroup; disabled: boolean; revoking: boolean; onRevoke: (id: string) => void }) {
	const m = getMessage();
	const [podsOpen, setPodsOpen] = useState(false);
	const [oldOpen, setOldOpen] = useState(false);
	const running = group.running > 0;
	return (
		<li className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0 space-y-1">
					<div className="flex flex-wrap items-center gap-2">
						<Server className="size-4 text-stone-500 dark:text-stone-400" />
						<span className="text-sm font-semibold text-stone-800 dark:text-stone-200">{group.name}</span>
						<Badge variant="outline" className={`font-normal ${running ? STATUS_TONE.active : STATUS_TONE.stale}`}>
							{running ? m.EDGE_GROUP_RUNNING(group.running, group.live.length) : m.EDGE_GROUP_NOT_RUNNING}
						</Badge>
						{group.health && (
							<Badge variant="outline" className={`font-normal ${HEALTH_TONE[group.health]}`}>
								{m.EDGE_HEALTH[group.health]}
							</Badge>
						)}
						{group.mixedVersions && (
							<Badge variant="outline" className="border-amber-200 font-normal text-amber-700 dark:border-amber-900 dark:text-amber-400">
								{m.EDGE_GROUP_MIXED_VERSIONS}
							</Badge>
						)}
					</div>
					<p className={MUTED}>
						{m.EDGE_GROUP_VERSIONS(group.versions)} · {m.EDGE_GROUP_LAST_SEEN(group.lastSeenAt ? formatDateTime(group.lastSeenAt) : m.EDGE_NEVER_SEEN)}
					</p>
					{group.live.length > 0 && (
						<p className={MUTED} title={m.EDGE_GROUP_TOTALS_HINT}>
							{m.EDGE_GROUP_TOTALS(group.requests, group.blocked)}
						</p>
					)}
				</div>
			</div>
			<div className="mt-3">
				<RouteChips routes={group.routes} />
			</div>
			<div className="mt-3 space-y-2">
				{group.live.length === 0 ? (
					<p className={MUTED}>{m.EDGE_GROUP_NO_LIVE}</p>
				) : (
					<>
						<button type="button" aria-expanded={podsOpen} onClick={() => setPodsOpen(!podsOpen)} className="flex items-center gap-1 text-xs font-medium text-stone-700 dark:text-stone-300">
							{podsOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
							{podsOpen ? m.EDGE_GROUP_HIDE_PODS : m.EDGE_GROUP_SHOW_PODS(group.live.length)}
						</button>
						{podsOpen && (
							<ul className="divide-y divide-stone-200 border-t border-stone-200 dark:divide-stone-800 dark:border-stone-800">
								{group.live.map((pod) => (
									<PodRow key={pod.id} pod={pod} disabled={disabled} revoking={revoking} onRevoke={onRevoke} />
								))}
							</ul>
						)}
					</>
				)}
				{group.old.length > 0 && (
					<div>
						<button type="button" aria-expanded={oldOpen} onClick={() => setOldOpen(!oldOpen)} className="flex items-center gap-1 text-xs font-medium text-stone-500 dark:text-stone-400">
							{oldOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
							{m.EDGE_GROUP_OLD(group.old.length)}
						</button>
						{oldOpen && (
							<div className="mt-1 space-y-1">
								<p className={MUTED}>{m.EDGE_GROUP_OLD_HINT}</p>
								<ul className="divide-y divide-stone-200 border-t border-stone-200 dark:divide-stone-800 dark:border-stone-800">
									{group.old.map((pod) => (
										<PodRow key={pod.id} pod={pod} disabled={disabled} revoking={revoking} onRevoke={onRevoke} />
									))}
								</ul>
							</div>
						)}
					</div>
				)}
			</div>
		</li>
	);
}

/** `onInstall`: opens the Install tab from the empty state. `disabled`: no working environment, so nothing can change. */
export default function EdgeInstanceGroups({ reloadKey, disabled, onChanged, onInstall }: { reloadKey: string; disabled: boolean; onChanged?: () => void; onInstall?: () => void }) {
	const m = getMessage();
	const { data, error, isLoading, fireRequest } = useFetchWrapper<{ instances: EdgeInstanceRow[] }>();
	const { fireRequest: revoke, isLoading: revoking } = useFetchWrapper<{ revoked: boolean }>();
	const { fireRequest: clear, isLoading: clearing } = useFetchWrapper<{ revoked: number }>();
	const [confirmOpen, setConfirmOpen] = useState(false);
	const load = useCallback(() => fireRequest({ requestType: "GET", url: "/api/edge/instances" }), [fireRequest]);

	useEffect(() => {
		if (!disabled) load();
	}, [load, reloadKey, disabled]);

	const changed = () => {
		load();
		onChanged?.();
	};

	const onRevoke = (id: string) =>
		revoke({
			requestType: "DELETE",
			url: `/api/edge/instances/${encodeURIComponent(id)}`,
			successCb: () => {
				toast.success(m.EDGE_INSTANCE_REVOKED);
				changed();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED),
		});

	const onClear = () =>
		clear({
			requestType: "DELETE",
			url: `/api/edge/instances?olderThanHours=${EDGE_CLEAR_AFTER_HOURS}`,
			successCb: (res?: { revoked: number }) => {
				setConfirmOpen(false);
				toast.success(m.EDGE_CLEAR_OLD_DONE(res?.revoked ?? 0));
				changed();
			},
			failureCb: (err?: string) => {
				setConfirmOpen(false);
				toast.error(err || m.OPERATION_FAILED);
			},
		});

	const instances = useMemo(() => data?.instances || [], [data]);
	const groups = useMemo(() => groupEdgeInstances(instances), [instances]);
	const clearable = useMemo(() => countClearableEdgeInstances(instances), [instances]);

	return (
		<Card className="w-full max-w-4xl">
			<CardHeader className="pb-4">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="min-w-0 space-y-1">
						<CardTitle className="flex items-center gap-2 text-base">
							<Server className="size-4" />
							{m.EDGE_INSTANCES_TITLE}
						</CardTitle>
						<p className="text-sm font-normal text-stone-500 dark:text-stone-400">{m.EDGE_GROUPS_DESCRIPTION}</p>
					</div>
					{data && instances.length > 0 && (
						<div className="flex flex-col items-end gap-1">
							<Button size="sm" variant="outline" disabled={disabled || clearing || clearable === 0} onClick={() => setConfirmOpen(true)}>
								{clearing ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Eraser className="mr-1.5 size-3.5" />}
								{m.EDGE_CLEAR_OLD}
							</Button>
							<p className={MUTED}>{clearable === 0 ? m.EDGE_CLEAR_OLD_NONE(EDGE_CLEAR_AFTER_HOURS) : m.EDGE_CLEAR_OLD_COUNT(clearable, EDGE_CLEAR_AFTER_HOURS)}</p>
						</div>
					)}
				</div>
			</CardHeader>
			<CardContent>
				{disabled ? (
					<p className={MUTED}>{m.EDGE_DISABLED_NOTICE}</p>
				) : isLoading && !data ? (
					<div className="h-24 animate-pulse bg-stone-100 dark:bg-stone-900" data-testid="edge-groups-loading" />
				) : error && !data ? (
					<div className="flex items-center justify-between gap-4">
						<p className="text-sm text-red-600 dark:text-red-400">{m.EDGE_INSTANCES_LOAD_FAILED}</p>
						<Button size="sm" variant="outline" onClick={load}>
							{m.EDGE_RETRY}
						</Button>
					</div>
				) : groups.length === 0 ? (
					<div className="flex flex-wrap items-center justify-between gap-3">
						<p className={MUTED}>{m.EDGE_GROUPS_EMPTY}</p>
						{onInstall && (
							<Button size="sm" variant="outline" onClick={onInstall}>
								{m.EDGE_GROUPS_GO_INSTALL}
							</Button>
						)}
					</div>
				) : (
					<ul className="space-y-3">
						{groups.map((g) => (
							<GroupCard key={g.name} group={g} disabled={disabled} revoking={revoking} onRevoke={onRevoke} />
						))}
					</ul>
				)}
			</CardContent>
			<AlertDialog open={confirmOpen} onOpenChange={(open) => !clearing && setConfirmOpen(open)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.EDGE_CLEAR_OLD_CONFIRM_TITLE}</AlertDialogTitle>
						<AlertDialogDescription>{m.EDGE_CLEAR_OLD_CONFIRM_BODY(clearable, EDGE_CLEAR_AFTER_HOURS)}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={clearing}>{m.CANCEL}</AlertDialogCancel>
						<AlertDialogAction
							disabled={clearing}
							onClick={(e) => {
								e.preventDefault();
								onClear();
							}}
						>
							{clearing && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
							{m.EDGE_CLEAR_OLD}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</Card>
	);
}
