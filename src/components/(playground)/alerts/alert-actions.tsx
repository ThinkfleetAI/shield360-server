"use client";

/**
 * SHIELD: alert silences in the inbox — badges saying why an alert is quiet
 * (snoozed, in maintenance, flapping, escalated, acknowledgement lapsing), a
 * menu to snooze, acknowledge with options or take an acknowledgement back,
 * and a bar for doing the same to several alerts at once.
 */

import Link from "next/link";
import { useState } from "react";
import { BellOff, ChevronDown, Route } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import DemoReadOnly, { useDemoReadOnly } from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { AlertView } from "@/lib/alerts/shared";
import { formatDateTime } from "@/utils/date";
import { alertsApi } from "./parts";

const SNOOZE_PRESETS = [60, 240, 1440, 10080];
const MAX_BULK = 100;

const BADGE = "inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset";
const NEUTRAL = "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700";
const WARN = "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900";

const isFuture = (iso: string | null | undefined) => !!iso && new Date(iso).getTime() > Date.now();

export function AlertSilenceBadges({ alert }: { alert: AlertView }) {
	const m = getMessage();
	const badges: { key: string; text: string; tone: string }[] = [];
	if (isFuture(alert.snoozedUntil)) badges.push({ key: "snoozed", text: m.ALERTS_SNOOZED_UNTIL(formatDateTime(alert.snoozedUntil)), tone: NEUTRAL });
	if (alert.inMaintenance) badges.push({ key: "maintenance", text: m.ALERTS_IN_MAINTENANCE, tone: NEUTRAL });
	if (alert.flapping) badges.push({ key: "flapping", text: m.ALERTS_FLAPPING, tone: WARN });
	if (alert.escalatedAt) badges.push({ key: "escalated", text: m.ALERTS_ESCALATED_AT(formatDateTime(alert.escalatedAt)), tone: WARN });
	if (alert.acknowledgedAt && alert.acknowledgedUntil) badges.push({ key: "ack-until", text: m.ALERTS_ACK_UNTIL(formatDateTime(alert.acknowledgedUntil)), tone: NEUTRAL });
	if (alert.acknowledgedAt && alert.acknowledgedSticky) badges.push({ key: "sticky", text: m.ALERTS_ACK_STICKY, tone: NEUTRAL });
	if (!badges.length) return null;
	return (
		<div className="flex flex-wrap gap-1.5">
			{badges.map((b) => (
				<span key={b.key} className={`${BADGE} ${b.tone}`}>
					{b.text}
				</span>
			))}
		</div>
	);
}

export function snoozeLabel(minutes: number): string {
	const m = getMessage();
	return minutes % 1440 === 0 ? m.ALERTS_SNOOZE_DAYS(minutes / 1440) : m.ALERTS_SNOOZE_HOURS(minutes / 60);
}

/** The per-alert menu: snooze, acknowledge with options, take back. */
export function AlertSilenceActions({ alert, canManage, onChange }: { alert: AlertView; canManage: boolean; onChange: (alert: AlertView) => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	// SHIELD: demo — the actions show, disabled, in the read-only demo.
	const locked = useDemoReadOnly();
	const run = async (url: string, method: string, body: unknown, done: string) => {
		setBusy(true);
		try {
			onChange(await alertsApi<AlertView>(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
			toast.success(done);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_ACTION_FAILED);
		} finally {
			setBusy(false);
		}
	};
	const explain = (
		<Link
			href={`/alerts/routing?alert=${encodeURIComponent(alert.id)}`}
			className="inline-flex items-center gap-1 rounded-xs text-xs font-medium text-sky-700 outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-sky-500 dark:text-sky-400"
		>
			<Route className="h-3 w-3" aria-hidden />
			{m.ALERTS_WHY_ROUTED}
		</Link>
	);
	if (!canManage || alert.status === "resolved") return explain;
	const snoozed = isFuture(alert.snoozedUntil);
	const base = `/api/alerting/events/${encodeURIComponent(alert.id)}`;
	if (locked) {
		return (
			<>
				{explain}
				<DemoReadOnly>
					<Button size="sm" variant="outline" aria-label={m.ALERTS_MORE_ACTIONS(alert.title)}>
						<BellOff className="mr-1.5 h-3.5 w-3.5" aria-hidden />
						{m.ALERTS_SILENCE}
						<ChevronDown className="ml-1 h-3 w-3" aria-hidden />
					</Button>
				</DemoReadOnly>
			</>
		);
	}
	return (
		<>
			{explain}
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button size="sm" variant="outline" disabled={busy} aria-label={m.ALERTS_MORE_ACTIONS(alert.title)}>
						<BellOff className="mr-1.5 h-3.5 w-3.5" aria-hidden />
						{m.ALERTS_SILENCE}
						<ChevronDown className="ml-1 h-3 w-3" aria-hidden />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuLabel>{m.ALERTS_SNOOZE_FOR}</DropdownMenuLabel>
					{SNOOZE_PRESETS.map((minutes) => (
						<DropdownMenuItem key={minutes} onSelect={() => run(`${base}/snooze`, "POST", { minutes }, m.ALERTS_SNOOZED)}>
							{snoozeLabel(minutes)}
						</DropdownMenuItem>
					))}
					{snoozed ? <DropdownMenuItem onSelect={() => run(`${base}/snooze`, "DELETE", undefined, m.ALERTS_UNSNOOZED)}>{m.ALERTS_UNSNOOZE}</DropdownMenuItem> : null}
					<DropdownMenuSeparator />
					{alert.acknowledgedAt ? (
						<DropdownMenuItem onSelect={() => run(`${base}/acknowledge`, "DELETE", undefined, m.ALERTS_UNACKNOWLEDGED)}>{m.ALERTS_UNACKNOWLEDGE}</DropdownMenuItem>
					) : (
						<>
							<DropdownMenuItem onSelect={() => run(`${base}/acknowledge`, "POST", { sticky: true }, m.ALERTS_ACKNOWLEDGED)}>{m.ALERTS_ACK_STICKY_ACTION}</DropdownMenuItem>
							<DropdownMenuItem
								onSelect={() => run(`${base}/acknowledge`, "POST", { expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, m.ALERTS_ACKNOWLEDGED)}
							>
								{m.ALERTS_ACK_FOR_A_DAY}
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
		</>
	);
}

/** Acts on the selected alerts at once. */
export function AlertBulkBar({ ids, onDone, onClear }: { ids: string[]; onDone: (items: AlertView[]) => void; onClear: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const locked = useDemoReadOnly();
	if (!ids.length) return null;
	const run = async (action: string, extra: Record<string, unknown> = {}) => {
		setBusy(true);
		try {
			const result = await alertsApi<{ items: AlertView[]; missing: number }>("/api/alerting/events/bulk", {
				method: "POST",
				body: JSON.stringify({ action, ids: ids.slice(0, MAX_BULK), ...extra }),
			});
			onDone(result.items);
			toast.success(m.ALERTS_BULK_DONE(result.items.length));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_ACTION_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div
			role="region"
			aria-label={m.ALERTS_BULK_LABEL}
			className="flex flex-wrap items-center gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-sm dark:border-stone-800 dark:bg-stone-900"
		>
			<span className="font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_BULK_SELECTED(ids.length, MAX_BULK)}</span>
			<DemoReadOnly>
				<Button size="sm" variant="outline" disabled={busy} onClick={() => run("acknowledge")}>
					{m.ALERTS_ACKNOWLEDGE}
				</Button>
			</DemoReadOnly>
			<DemoReadOnly>
				<Button size="sm" variant="outline" disabled={busy} onClick={() => run("unacknowledge")}>
					{m.ALERTS_UNACKNOWLEDGE}
				</Button>
			</DemoReadOnly>
			<DropdownMenu>
				<DropdownMenuTrigger asChild disabled={locked}>
					<Button size="sm" variant="outline" disabled={busy || locked} title={locked ? m.DEMO_READ_ONLY_HINT : undefined}>
						{m.ALERTS_SNOOZE_FOR}
						<ChevronDown className="ml-1 h-3 w-3" aria-hidden />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent>
					{SNOOZE_PRESETS.map((minutes) => (
						<DropdownMenuItem key={minutes} onSelect={() => run("snooze", { minutes })}>
							{snoozeLabel(minutes)}
						</DropdownMenuItem>
					))}
					<DropdownMenuItem onSelect={() => run("unsnooze")}>{m.ALERTS_UNSNOOZE}</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<Button size="sm" variant="ghost" disabled={busy} onClick={onClear}>
				{m.ALERTS_BULK_CLEAR}
			</Button>
		</div>
	);
}
