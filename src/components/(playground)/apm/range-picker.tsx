"use client";

import getMessage from "@/constants/messages";
import type { ApmRange } from "@/lib/apm/shared";

/** SHIELD: APM — the range segmented control. */
export default function RangePicker({ value, options, onChange }: { value: ApmRange; options: readonly ApmRange[]; onChange: (r: ApmRange) => void }) {
	const m = getMessage();
	return (
		<div role="group" aria-label={m.APM_RANGE_LABEL} className="inline-flex rounded-md border border-stone-200 dark:border-stone-700">
			{options.map((r) => (
				<button
					key={r}
					type="button"
					aria-pressed={value === r}
					onClick={() => onChange(r)}
					className={`px-2.5 py-1 text-xs font-medium first:rounded-l-md last:rounded-r-md ${
						value === r ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
					}`}
				>
					{r.toUpperCase()}
				</button>
			))}
		</div>
	);
}
