"use client";

/**
 * Empty state for the "Coding Agents" tab on /agents, shown until coding-agent
 * telemetry arrives.
 *
 * Setup is the same for every machine: install the CLI from this server with
 * the organisation's install key. The collector then installs hooks for
 * whichever agents (Claude Code, Cursor, Codex) are on the machine and checks
 * again hourly, so there is nothing per-vendor to choose here.
 */

import { BotMessageSquare } from "lucide-react";
import CollectorSetup from "@/components/(playground)/collector/setup";
import { Card, CardContent } from "@/components/ui/card";
import getMessage from "@/constants/messages";

interface NoCodingAgentsProps {
	/** Compact mode for rendering inside the tab body, where the tabs already give context. */
	compact?: boolean;
}

export default function NoCodingAgents({ compact = false }: NoCodingAgentsProps) {
	const m = getMessage();
	const steps = [
		m.CODING_AGENTS_STEP_RUN,
		m.CODING_AGENTS_STEP_HOOKS,
		m.CODING_AGENTS_STEP_RESTART,
		m.CODING_AGENTS_STEP_CODEX,
	];

	return (
		<div
			className={`flex w-full flex-col items-center ${compact ? "px-1 py-6" : "justify-center px-4 py-12"}`}
		>
			<div className="w-full max-w-3xl">
				{!compact && (
					<div className="mb-8 flex flex-col items-center">
						<div className="mb-4 flex size-16 items-center justify-center rounded-full bg-stone-100 dark:bg-stone-800">
							<BotMessageSquare className="size-8 text-stone-500 dark:text-stone-400" />
						</div>
						<h2 className="mb-2 text-2xl font-semibold text-stone-700 dark:text-stone-200">
							{m.CODING_AGENTS_EMPTY_TITLE}
						</h2>
						<p className="max-w-md text-center text-sm text-stone-500 dark:text-stone-400">
							{m.CODING_AGENTS_EMPTY_DESCRIPTION}
						</p>
					</div>
				)}

				<CollectorSetup compact />

				<Card className="mt-4">
					<CardContent className="py-4">
						<p className="mb-2 text-sm font-medium text-stone-700 dark:text-stone-200">
							{m.CODING_AGENTS_WHAT_HAPPENS}
						</p>
						<ol className="space-y-1.5">
							{steps.map((step, index) => (
								<li key={step} className="flex gap-2 text-xs text-stone-600 dark:text-stone-400">
									<span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-stone-200 text-[10px] font-medium text-stone-600 dark:bg-stone-800 dark:text-stone-300">
										{index + 1}
									</span>
									{step}
								</li>
							))}
						</ol>
					</CardContent>
				</Card>
			</div>
		</div>
	);
}
