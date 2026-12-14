"use client";

import { CheckCircle, Circle } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import type { SetupStep } from "@/lib/command/engineering/view";

// SHIELD: Engineering command center — a new environment opens on what to
// send first, not on six empty sections. Each step opens the Engineering page
// that sets it up and ticks itself once data arrives.

export default function SetupChecklist({ steps }: { steps: SetupStep[] }) {
	const m = getMessage();
	const done = steps.filter((s) => s.done).length;
	return (
		<section aria-labelledby="eng-setup-title" className="rounded-xl border border-border-secondary bg-bg-primary p-6 shadow-xs">
			<h2 id="eng-setup-title" className="text-md font-semibold text-text-primary">
				{m.ENG_CC_SETUP_TITLE}
			</h2>
			<p className="mt-1 text-sm text-tertiary">{m.ENG_CC_SETUP_BODY(done, steps.length)}</p>
			<ol className="mt-4 divide-y divide-border-secondary rounded-lg border border-border-secondary">
				{steps.map((step) => (
					<li key={step.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
						{step.done ? <CheckCircle className="size-5 shrink-0 text-fg-success-primary" aria-hidden /> : <Circle className="size-5 shrink-0 text-fg-quaternary" aria-hidden />}
						<div className="min-w-0 flex-1">
							<p className="text-sm font-medium text-text-primary">{m.ENG_CC_SETUP_STEP[step.id].title}</p>
							<p className="text-xs text-tertiary">{m.ENG_CC_SETUP_STEP[step.id].body}</p>
						</div>
						<span className="sr-only">{step.done ? m.ENG_CC_SETUP_DONE : m.ENG_CC_SETUP_TODO}</span>
						{step.done ? null : (
							<Button size="sm" color="secondary" href={step.href}>
								{m.ENG_CC_SETUP_STEP[step.id].action}
							</Button>
						)}
					</li>
				))}
			</ol>
		</section>
	);
}
