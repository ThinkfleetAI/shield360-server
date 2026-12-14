"use client";

import { riskBand } from "@/lib/security/risk/score";
import { Pill, type Tone } from "./parts";

// SHIELD: risk scoring — a 0-100 score as a bar and its number, coloured by band.

const BAND_TONE: Record<"high" | "medium" | "low", Tone> = { high: "danger", medium: "warning", low: "neutral" };
const BAR: Record<"high" | "medium" | "low", string> = { high: "bg-fg-error-secondary", medium: "bg-fg-warning-secondary", low: "bg-fg-quaternary" };

export function ScoreBar({ score }: { score: number }) {
	const band = riskBand(score);
	return (
		<div className="flex items-center gap-2">
			<div className="h-2 w-24 overflow-hidden rounded-full bg-bg-tertiary" aria-hidden>
				<div className={`h-full ${BAR[band]}`} style={{ width: `${Math.max(2, Math.min(100, score))}%` }} />
			</div>
			<Pill tone={BAND_TONE[band]}>{score}</Pill>
		</div>
	);
}
