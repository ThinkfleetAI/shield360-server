"use client";

import getMessage from "@/constants/messages";
import { cn } from "@/lib/utils";
import type { AgentConnection } from "@/types/agents";

// SHIELD: inventory — a green, amber or red light for whether an app or agent
// is connected now, with when it was last active (lib/platform/agents/connection.ts).

const DOT: Record<AgentConnection, string> = {
	connected: "bg-emerald-500",
	idle: "bg-amber-500",
	disconnected: "bg-red-500",
};

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
	["day", 86_400_000],
	["hour", 3_600_000],
	["minute", 60_000],
];

/** "3 minutes ago", in the browser's language; "now" under a minute. */
export function relativeTime(iso: string, now = Date.now()): string {
	const ms = Date.parse(iso);
	if (!Number.isFinite(ms)) return "";
	const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
	const diff = ms - now;
	for (const [unit, size] of UNITS) {
		if (Math.abs(diff) >= size) return format.format(Math.round(diff / size), unit);
	}
	return format.format(0, "second");
}

export default function ConnectionBadge({
	connection,
	lastActivity,
	className,
}: {
	connection?: AgentConnection;
	lastActivity?: string | null;
	className?: string;
}) {
	const m = getMessage();
	const state: AgentConnection = connection || "disconnected";
	const when = lastActivity ? relativeTime(lastActivity) : "";
	const title = [m.AGENTS_CONNECTION_HINTS[state], when ? m.AGENTS_LAST_ACTIVITY(when) : m.AGENTS_NO_ACTIVITY].join(" ");
	return (
		<span className={cn("inline-flex items-center gap-1.5 text-xs whitespace-nowrap", className)} title={title} data-connection={state}>
			<span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", DOT[state], state === "connected" && "animate-pulse")} />
			<span className="font-medium text-stone-700 dark:text-stone-200">{m.AGENTS_CONNECTION_LABELS[state]}</span>
			{when ? <span className="text-stone-500 dark:text-stone-400">{when}</span> : null}
		</span>
	);
}
