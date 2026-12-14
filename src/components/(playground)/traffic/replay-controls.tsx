"use client";

import { Pause, Play, RotateCcw, X } from "lucide-react";
import getMessage from "@/constants/messages";
import type { ReplayState } from "./use-replay";
import { formatDateTime } from "./traffic-format";

const DURATIONS = [15_000, 30_000, 60_000, 180_000];

interface ReplayControlsProps {
	replay: ReplayState;
	range: { start: number; end: number };
	total: number;
	truncated?: boolean;
	onClose: () => void;
}

const BUTTON =
	"inline-flex size-7 items-center justify-center rounded-md border border-stone-200 bg-white text-stone-700 hover:bg-stone-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800";

/**
 * Play, pause, scrub and pick a playback length. The map above it grows as
 * calls play: an edge appears with its first call, thickens with each one,
 * and flashes as a call travels along it.
 */
export default function ReplayControls({ replay, range, total, truncated, onClose }: ReplayControlsProps) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 p-2.5 dark:border-emerald-900/70 dark:bg-emerald-950/30">
			<div className="flex flex-wrap items-center gap-2">
				<button
					type="button"
					className={BUTTON}
					onClick={replay.playing ? replay.pause : replay.play}
					aria-label={replay.playing ? m.TRAFFIC_REPLAY_PAUSE : m.TRAFFIC_REPLAY_PLAY}
					title={replay.playing ? m.TRAFFIC_REPLAY_PAUSE : m.TRAFFIC_REPLAY_PLAY}
				>
					{replay.playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
				</button>
				<button type="button" className={BUTTON} onClick={replay.restart} aria-label={m.TRAFFIC_REPLAY_RESTART} title={m.TRAFFIC_REPLAY_RESTART}>
					<RotateCcw className="size-3.5" />
				</button>
				<span className="text-xs font-medium tabular-nums text-stone-700 dark:text-stone-200">{formatDateTime(replay.playhead)}</span>
				<span className="text-xs tabular-nums text-stone-500 dark:text-stone-400">{m.TRAFFIC_REPLAY_PROGRESS(replay.played, total)}</span>
				<div role="group" aria-label={m.TRAFFIC_REPLAY_LENGTH} className="ml-auto flex items-center gap-1">
					<span className="text-xs text-stone-500 dark:text-stone-400">{m.TRAFFIC_REPLAY_LENGTH}</span>
					{DURATIONS.map((d) => (
						<button
							key={d}
							type="button"
							aria-pressed={replay.durationMs === d}
							onClick={() => replay.setDurationMs(d)}
							className={`rounded-md border px-1.5 py-0.5 text-xs transition focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 ${
								replay.durationMs === d
									? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
									: "border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{m.TRAFFIC_REPLAY_DURATION(d / 1000)}
						</button>
					))}
				</div>
				<button type="button" className={BUTTON} onClick={onClose} aria-label={m.TRAFFIC_REPLAY_CLOSE} title={m.TRAFFIC_REPLAY_CLOSE}>
					<X className="size-3.5" />
				</button>
			</div>
			<input
				type="range"
				min={range.start}
				max={range.end}
				step={Math.max(1, Math.floor((range.end - range.start) / 1000))}
				value={replay.playhead}
				onChange={(e) => replay.seek(Number(e.target.value))}
				aria-label={m.TRAFFIC_REPLAY_SCRUB}
				className="w-full accent-emerald-600"
			/>
			{truncated ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.TRAFFIC_REPLAY_TRUNCATED}</p> : null}
		</div>
	);
}
