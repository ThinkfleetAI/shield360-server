"use client";

/**
 * SHIELD: feature flags — what a rule or the fallthrough serves: one
 * variation, or a percentage rollout across variations. Rollout sliders are
 * in percent; the flag stores thousandths of a percent, and the total must be
 * exactly 100% before the flag can be saved (the server checks it again).
 */

import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Button } from "@/components/ui/button";
import { SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { BUCKETS, type Serve } from "@/lib/platform/flags/engine";
import { percentOf, weightOf } from "@/lib/platform/flags/types";
import { cn } from "@/lib/utils";

export type VariationOption = { key: string; label: string };

/** The rollout's total, in thousandths of a percent. */
export const rolloutTotal = (serve: Serve) => ("rollout" in serve && serve.rollout ? serve.rollout.weights.reduce((sum, w) => sum + (Number.isFinite(w.weight) ? w.weight : 0), 0) : BUCKETS);

/** Whether a serve can be saved: a known variation, or a rollout that adds up to 100%. */
export const serveValid = (serve: Serve, variations: VariationOption[]) =>
	"rollout" in serve && serve.rollout
		? rolloutTotal(serve) === BUCKETS && serve.rollout.weights.every((w) => variations.some((v) => v.key === w.variation))
		: variations.some((v) => v.key === (serve as { variation: string }).variation);

/** An even split across the variations, the remainder on the first. */
export function evenRollout(variations: VariationOption[], bucketBy?: string): Serve {
	const n = Math.max(variations.length, 1);
	const share = Math.floor(BUCKETS / n);
	const weights = variations.map((v, i) => ({ variation: v.key, weight: share + (i === 0 ? BUCKETS - share * n : 0) }));
	return { rollout: { ...(bucketBy ? { bucketBy } : {}), weights } };
}

export default function ServeEditor({
	value,
	variations,
	onChange,
	disabled,
	idPrefix,
}: {
	value: Serve;
	variations: VariationOption[];
	onChange: (serve: Serve) => void;
	disabled?: boolean;
	idPrefix: string;
}) {
	const m = getMessage();
	const rollout = "rollout" in value && value.rollout ? value.rollout : null;
	const mode = rollout ? "rollout" : "variation";

	const setMode = (next: string) => {
		if (next === mode) return;
		onChange(next === "rollout" ? evenRollout(variations) : { variation: variations[0]?.key ?? "" });
	};

	const weightFor = (key: string) => rollout?.weights.find((w) => w.variation === key)?.weight ?? 0;
	const setWeight = (key: string, percent: number) => {
		if (!rollout) return;
		const clamped = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0));
		const weights = variations.map((v) => ({ variation: v.key, weight: v.key === key ? weightOf(clamped) : weightFor(v.key) }));
		onChange({ rollout: { ...(rollout.bucketBy ? { bucketBy: rollout.bucketBy } : {}), weights } });
	};
	const total = rollout ? rolloutTotal(value) : BUCKETS;

	return (
		<div className="space-y-2">
			<div className="flex flex-wrap items-center gap-2">
				<select
					aria-label={m.FLAGS_SERVE_MODE}
					className={cn(SELECT_CLASSES, "w-auto")}
					value={mode}
					disabled={disabled}
					onChange={(e) => setMode(e.target.value)}
				>
					<option value="variation">{m.FLAGS_SERVE_VARIATION}</option>
					<option value="rollout">{m.FLAGS_SERVE_ROLLOUT}</option>
				</select>
				{mode === "variation" ? (
					<select
						aria-label={m.FLAGS_SERVE_WHICH}
						className={cn(SELECT_CLASSES, "w-auto min-w-40")}
						value={(value as { variation: string }).variation}
						disabled={disabled}
						onChange={(e) => onChange({ variation: e.target.value })}
					>
						{variations.map((v) => (
							<option key={v.key} value={v.key}>
								{v.label}
							</option>
						))}
					</select>
				) : (
					<>
						<Input
							aria-label={m.FLAGS_ROLLOUT_BUCKET_BY}
							placeholder={m.FLAGS_ROLLOUT_BUCKET_BY_PLACEHOLDER}
							className="h-9 w-48"
							value={rollout?.bucketBy ?? ""}
							disabled={disabled}
							onChange={(e) => {
								const bucketBy = e.target.value.trim();
								onChange({ rollout: { ...(bucketBy ? { bucketBy } : {}), weights: rollout?.weights ?? [] } });
							}}
						/>
						<Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onChange(evenRollout(variations, rollout?.bucketBy))}>
							{m.FLAGS_ROLLOUT_SPLIT_EVENLY}
						</Button>
					</>
				)}
			</div>
			{rollout ? (
				<div className="space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
					{variations.map((v) => {
						const percent = percentOf(weightFor(v.key));
						const id = `${idPrefix}-${v.key}`;
						return (
							<div key={v.key} className="grid grid-cols-[minmax(6rem,10rem)_1fr_6rem] items-center gap-3">
								<label htmlFor={id} className="truncate text-sm text-stone-700 dark:text-stone-300" title={v.label}>
									{v.label}
								</label>
								<Slider
									value={[percent]}
									min={0}
									max={100}
									step={0.1}
									disabled={disabled}
									aria-label={m.FLAGS_ROLLOUT_SLIDER(v.label)}
									onValueChange={([next]) => setWeight(v.key, next)}
								/>
								<div className="flex items-center gap-1">
									<Input
										id={id}
										type="number"
										min={0}
										max={100}
										step={0.001}
										className="h-8 text-right"
										value={percent}
										disabled={disabled}
										onChange={(e) => setWeight(v.key, Number(e.target.value))}
									/>
									<span className="text-xs text-stone-500 dark:text-stone-400">%</span>
								</div>
							</div>
						);
					})}
					<p
						role={total === BUCKETS ? undefined : "alert"}
						className={total === BUCKETS ? "text-xs text-stone-500 dark:text-stone-400" : "text-xs font-medium text-red-700 dark:text-red-400"}
					>
						{total === BUCKETS ? m.FLAGS_ROLLOUT_TOTAL_OK : m.FLAGS_ROLLOUT_TOTAL_WRONG(percentOf(total))}
					</p>
				</div>
			) : null}
		</div>
	);
}
