"use client";

import Link from "next/link";
import getMessage from "@/constants/messages";
import { CLOUDS } from "@/lib/platform/cloud-metrics/catalog";

// SHIELD: cloud metrics — the setup page's pointer to connecting AWS, Azure or
// Google Cloud monitoring; the connections themselves live on Infrastructure → Cloud.

const BODY = "mb-2 text-xs text-stone-600 dark:text-stone-400";

export default function SetupCloud() {
	const m = getMessage();
	return (
		<div className="flex flex-col rounded-lg border border-stone-200 p-4 dark:border-stone-800" data-testid="setup-cloud">
			<p className={BODY}>{m.SETUP_CLOUD_INTRO}</p>
			<ul className="mb-3 list-disc pl-5 text-xs text-stone-700 dark:text-stone-300">
				{CLOUDS.map((c) => (
					<li key={c}>
						<span className="font-medium">{m.CLOUD_METRICS_CLOUD_NAMES[c]}</span> — {m.CLOUD_METRICS_CLOUD_SOURCES[c]}
					</li>
				))}
			</ul>
			<Link className="text-xs font-medium text-primary hover:underline" href="/telemetry/cloud">
				{m.SETUP_CLOUD_OPEN}
			</Link>
		</div>
	);
}
