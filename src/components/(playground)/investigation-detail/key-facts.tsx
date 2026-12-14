"use client";

/**
 * SHIELD: investigation detail pages — the header above the tabs: the
 * record's title, status and severity, and its key facts, each opening what
 * it names when it names something.
 */

import Link from "next/link";
import getMessage from "@/constants/messages";
import type { FactTone, KeyFact } from "@/lib/investigation/shared";
import type { Severity } from "@/lib/investigation/template";
import { cn } from "@/lib/utils";
import { Chip, DualTime, SEVERITY_TONE } from "./parts";

export type KeyFactsHeaderProps = {
	title: string;
	status: { label: string; tone: FactTone };
	severity: Severity;
	facts: KeyFact[];
	/** Buttons beside the title (open in its list, ask Rex, …). */
	actions?: React.ReactNode;
};

function FactValue({ fact }: { fact: KeyFact }) {
	const body = fact.time ? <DualTime iso={fact.value} compact /> : <span className={cn(fact.mono && "font-mono text-xs", "break-all")}>{fact.value}</span>;
	const toned = fact.tone && fact.tone !== "neutral" && !fact.time ? <Chip tone={fact.tone}>{body}</Chip> : body;
	return fact.href ? (
		<Link href={fact.href} className="text-sky-700 hover:underline dark:text-sky-400">
			{toned}
		</Link>
	) : (
		toned
	);
}

export default function KeyFactsHeader({ title, status, severity, facts, actions }: KeyFactsHeaderProps) {
	const m = getMessage();
	return (
		<header className="flex flex-col gap-3 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900" data-testid="investigation-key-facts">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex min-w-0 flex-col gap-1.5">
					<h1 className="wrap-break-word text-base font-semibold text-stone-900 dark:text-stone-100">{title}</h1>
					<div className="flex flex-wrap items-center gap-2">
						<Chip tone={status.tone}>{status.label}</Chip>
						<Chip tone={SEVERITY_TONE[severity]}>{m.INVT_SEVERITY_LABELS[severity]}</Chip>
					</div>
				</div>
				{actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
			</div>
			{facts.length ? (
				<dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
					{facts.map((fact) => (
						<div key={fact.key} className="flex min-w-0 flex-col gap-0.5">
							<dt className="text-xs text-stone-500 dark:text-stone-400">{fact.label}</dt>
							<dd className="min-w-0 text-sm text-stone-900 dark:text-stone-100">
								<FactValue fact={fact} />
							</dd>
						</div>
					))}
				</dl>
			) : null}
		</header>
	);
}
