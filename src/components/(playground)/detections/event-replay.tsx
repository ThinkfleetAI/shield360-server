"use client";

/**
 * SHIELD: security event replay — a step timeline with play, pause, step,
 * speed and a scrubber. Steps up to the current one are shown in full, the
 * rest dimmed; selecting a step jumps to it. Presentation only: the steps
 * come from the event's route.
 */

import { type ReactNode, useEffect, useState } from "react";
import { Pause, Play, RotateCcw, SkipBack, SkipForward } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { cn } from "@/lib/utils";

export type PlayerStep = {
	id: string;
	at: string;
	label: string;
	title: string;
	detail?: string;
	tone: "neutral" | "warn" | "stop" | "ok";
	current?: boolean;
};

export const REPLAY_SPEEDS = [0.5, 1, 2, 4] as const;
/** At 1×, one step a second and a quarter. */
export const REPLAY_STEP_MS = 1250;

const DOT: Record<PlayerStep["tone"], string> = {
	neutral: "bg-stone-400 dark:bg-stone-500",
	warn: "bg-amber-500",
	stop: "bg-rose-500",
	ok: "bg-emerald-500",
};

const SELECT = "h-8 rounded-sm border border-stone-200 bg-white px-2 text-xs text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200";

/** The step a scrubber or step button moves to, kept within the steps. */
export const clampStep = (index: number, total: number) => (total <= 0 ? 0 : Math.max(0, Math.min(total - 1, index)));

export default function EventReplay({
	steps,
	origin,
	testId,
	detailFor,
}: {
	steps: PlayerStep[];
	origin: string;
	testId?: string;
	/** SHIELD: content capture — more about the selected step (what was captured of it), shown under it. */
	detailFor?: (stepId: string) => ReactNode;
}) {
	const m = getMessage();
	const total = steps.length;
	const [index, setIndex] = useState(0);
	const [playing, setPlaying] = useState(false);
	const [speed, setSpeed] = useState<number>(1);

	// A new set of steps starts from the beginning.
	useEffect(() => {
		setIndex(0);
		setPlaying(false);
	}, [steps]);

	useEffect(() => {
		if (!playing) return;
		if (index >= total - 1) {
			setPlaying(false);
			return;
		}
		const timer = setTimeout(() => setIndex((i) => clampStep(i + 1, total)), REPLAY_STEP_MS / speed);
		return () => clearTimeout(timer);
	}, [playing, index, total, speed]);

	if (!total) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.SECURITY_EVENT_REPLAY_EMPTY}</p>;

	const originMs = Date.parse(origin);
	const go = (next: number) => {
		setPlaying(false);
		setIndex(clampStep(next, total));
	};
	const toggle = () => {
		if (playing) return setPlaying(false);
		if (index >= total - 1) setIndex(0);
		setPlaying(true);
	};

	return (
		<div className="flex flex-col gap-3" data-testid={testId}>
			<div className="flex flex-wrap items-center gap-2">
				<Button size="sm" variant="outline" onClick={() => go(0)} aria-label={m.SECURITY_EVENT_REPLAY_RESTART} title={m.SECURITY_EVENT_REPLAY_RESTART}>
					<RotateCcw className="h-3.5 w-3.5" />
				</Button>
				<Button size="sm" variant="outline" onClick={() => go(index - 1)} disabled={index === 0} aria-label={m.SECURITY_EVENT_REPLAY_BACK} title={m.SECURITY_EVENT_REPLAY_BACK}>
					<SkipBack className="h-3.5 w-3.5" />
				</Button>
				<Button size="sm" onClick={toggle} aria-label={playing ? m.SECURITY_EVENT_REPLAY_PAUSE : m.SECURITY_EVENT_REPLAY_PLAY}>
					{playing ? <Pause className="mr-1 h-3.5 w-3.5" /> : <Play className="mr-1 h-3.5 w-3.5" />}
					{playing ? m.SECURITY_EVENT_REPLAY_PAUSE : m.SECURITY_EVENT_REPLAY_PLAY}
				</Button>
				<Button size="sm" variant="outline" onClick={() => go(index + 1)} disabled={index >= total - 1} aria-label={m.SECURITY_EVENT_REPLAY_FORWARD} title={m.SECURITY_EVENT_REPLAY_FORWARD}>
					<SkipForward className="h-3.5 w-3.5" />
				</Button>
				<label className="flex items-center gap-1 text-xs text-stone-500 dark:text-stone-400">
					{m.SECURITY_EVENT_REPLAY_SPEED}
					<select className={SELECT} value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
						{REPLAY_SPEEDS.map((s) => (
							<option key={s} value={s}>
								{m.SECURITY_EVENT_REPLAY_SPEED_VALUE(s)}
							</option>
						))}
					</select>
				</label>
				<span className="ml-auto text-xs tabular-nums text-stone-500 dark:text-stone-400" aria-live="polite">
					{m.SECURITY_EVENT_REPLAY_POSITION(index + 1, total)}
				</span>
			</div>
			<input
				type="range"
				min={0}
				max={total - 1}
				step={1}
				value={index}
				onChange={(e) => go(Number(e.target.value))}
				aria-label={m.SECURITY_EVENT_REPLAY_SCRUBBER}
				className="w-full accent-stone-900 dark:accent-stone-100"
			/>
			<ol className="flex flex-col">
				{steps.map((step, i) => {
					const at = Date.parse(step.at);
					const offset = Number.isNaN(at) || Number.isNaN(originMs) ? "" : m.SECURITY_EVENT_REPLAY_OFFSET(at - originMs);
					const detail = i === index && detailFor ? detailFor(step.id) : null;
					return (
						<li key={step.id} className="flex flex-wrap gap-x-3">
							<div className="flex flex-col items-center" aria-hidden>
								<span className={cn("mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full", DOT[step.tone], i === index && "ring-4 ring-sky-200 dark:ring-sky-900")} />
								{i < total - 1 ? <span className="w-px flex-1 bg-stone-200 dark:bg-stone-800" /> : null}
							</div>
							<button
								type="button"
								onClick={() => go(i)}
								aria-current={i === index ? "step" : undefined}
								className={cn(
									"mb-2 flex min-w-0 flex-1 flex-col rounded-sm px-2 py-1 text-left transition-opacity",
									i > index && "opacity-40",
									i === index && "bg-stone-100 dark:bg-stone-800",
									step.current && "border-l-2 border-rose-500"
								)}
							>
								<span className="flex flex-wrap items-baseline gap-x-2 text-[11px] uppercase tracking-wide text-stone-500 dark:text-stone-400">
									<span>{step.label}</span>
									{offset ? <span className="tabular-nums normal-case">{offset}</span> : null}
								</span>
								<span className="wrap-break-word text-sm text-stone-900 dark:text-stone-100">{step.title}</span>
								{step.detail ? <span className="wrap-break-word text-xs text-stone-500 dark:text-stone-400">{step.detail}</span> : null}
							</button>
							{detail ? <div className="mb-2 min-w-0 flex-1 basis-full pl-5">{detail}</div> : null}
						</li>
					);
				})}
			</ol>
		</div>
	);
}
