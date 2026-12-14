"use client";

/**
 * SHIELD: investigation detail pages — the Timeline tab: what the system and
 * people did, newest first, filtered by kind of step, by who took it and by
 * text. `before` renders above the list (a composer for a conversation, say);
 * entries a page adds (messages) are merged in with the record's own.
 */

import Link from "next/link";
import { useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { countByCategory, filterTimeline, sortTimeline, TIMELINE_ACTORS, TIMELINE_CATEGORIES, type TimelineActorType, type TimelineCategory, type TimelineEntry } from "@/lib/investigation/timeline";
import { cn } from "@/lib/utils";
import { SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { DualTime, LINK, MUTED, SECTION } from "./parts";

export type TimelineTabProps = {
	entries: TimelineEntry[];
	/** Rendered above the list. */
	before?: React.ReactNode;
};

const DOT: Record<TimelineCategory, string> = {
	status: "bg-sky-500",
	assignment: "bg-violet-500",
	action: "bg-rose-500",
	note: "bg-stone-400",
	automation: "bg-emerald-500",
	notification: "bg-amber-500",
	edit: "bg-amber-400",
	message: "bg-indigo-500",
};

export default function TimelineTab({ entries, before }: TimelineTabProps) {
	const m = getMessage();
	const [categories, setCategories] = useState<TimelineCategory[]>([]);
	const [actor, setActor] = useState<TimelineActorType | "">("");
	const [q, setQ] = useState("");
	const sorted = useMemo(() => sortTimeline(entries), [entries]);
	const counts = useMemo(() => countByCategory(sorted), [sorted]);
	const shown = useMemo(() => filterTimeline(sorted, { categories, actors: actor ? [actor] : [], q }), [sorted, categories, actor, q]);
	const toggle = (c: TimelineCategory) => setCategories((list) => (list.includes(c) ? list.filter((x) => x !== c) : [...list, c]));

	return (
		<div className="flex flex-col gap-4" data-testid="investigation-timeline">
			{before}
			<div className={SECTION}>
				<div className="flex flex-wrap items-center gap-2" role="group" aria-label={m.INVT_TIMELINE_FILTER}>
					{TIMELINE_CATEGORIES.filter((c) => counts[c] > 0).map((c) => (
						<button
							key={c}
							type="button"
							aria-pressed={categories.includes(c)}
							onClick={() => toggle(c)}
							className={cn(
								"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium",
								categories.includes(c)
									? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
									: "border-stone-200 text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
							)}
						>
							<span className={cn("h-2 w-2 rounded-full", DOT[c])} aria-hidden />
							{m.INVT_TIMELINE_CATEGORY_LABELS[c]}
							<span className="tabular-nums opacity-70">{counts[c]}</span>
						</button>
					))}
					<select aria-label={m.INVT_TIMELINE_ACTOR} className={cn(SELECT_CLASSES, "h-8 text-xs")} value={actor} onChange={(e) => setActor(e.target.value as TimelineActorType | "")}>
						<option value="">{m.INVT_TIMELINE_ACTOR_ALL}</option>
						{TIMELINE_ACTORS.map((a) => (
							<option key={a} value={a}>
								{m.INVT_TIMELINE_ACTOR_LABELS[a]}
							</option>
						))}
					</select>
					<Input className="h-8 w-48 text-xs" placeholder={m.INVT_SEARCH} aria-label={m.INVT_SEARCH} value={q} onChange={(e) => setQ(e.target.value)} />
				</div>
				{sorted.length === 0 ? (
					<p className={MUTED}>{m.INVT_TIMELINE_EMPTY}</p>
				) : shown.length === 0 ? (
					<p className={MUTED}>{m.INVT_TIMELINE_NO_MATCH}</p>
				) : (
					<ol className="flex flex-col">
						{shown.map((e) => (
							<li key={e.id} className="grid grid-cols-[1rem_1fr] gap-x-2 py-2" data-testid="investigation-timeline-entry">
								<span className={cn("mt-1.5 h-2.5 w-2.5 rounded-full", DOT[e.category])} aria-hidden />
								<div className="flex min-w-0 flex-col gap-0.5">
									<div className="flex flex-wrap items-baseline justify-between gap-2">
										<span className="text-sm font-medium text-stone-900 dark:text-stone-100">
											{e.href ? (
												<Link href={e.href} className={LINK}>
													{e.title}
												</Link>
											) : (
												e.title
											)}
										</span>
										<span className="text-xs text-stone-500 dark:text-stone-400">
											<DualTime iso={e.at} compact />
										</span>
									</div>
									<span className={MUTED}>
										{m.INVT_TIMELINE_CATEGORY_LABELS[e.category]} · {e.actor.name ? m.INVT_TIMELINE_BY(m.INVT_TIMELINE_ACTOR_LABELS[e.actor.type], e.actor.name) : m.INVT_TIMELINE_ACTOR_LABELS[e.actor.type]}
									</span>
									{e.detail ? <p className="whitespace-pre-wrap break-words text-xs text-stone-700 dark:text-stone-300">{e.detail}</p> : null}
								</div>
							</li>
						))}
					</ol>
				)}
			</div>
		</div>
	);
}
