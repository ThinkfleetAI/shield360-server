"use client";

// SHIELD: AI Defense — "New in your logs": new and bursting log templates
// found by the pattern miner, in plain sentences, most severe first. The raw
// template is one click down; each item has one next action (show the lines).
// When AI explanations cannot run, the strip says why and how to fix it.

import { useCallback, useEffect, useState } from "react";
import getMessage from "@/constants/messages";
import { DIGEST_WINDOWS, type DigestWindow, type LogPatternDigest, type LogTemplateView } from "@/lib/platform/analyst/log-patterns/types";
import { itemSentence, itemSeverity, templateSearchText } from "@/lib/platform/analyst/log-patterns/view";

const SEVERITY_CLASS = {
	critical: "bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300",
	warning: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
	info: "bg-bg-secondary text-tertiary",
} as const;

function Item({ item, onShow }: { item: LogTemplateView; onShow: (search: string) => void }) {
	const m = getMessage();
	const severity = itemSeverity(item);
	return (
		<li className="flex flex-col gap-1 rounded-md border border-secondary p-2">
			<div className="flex flex-wrap items-center gap-2">
				<span className={`rounded-sm px-1.5 py-0.5 text-xs font-medium ${SEVERITY_CLASS[severity]}`}>{m.ANALYST_LOG_SEVERITY_LABELS[severity]}</span>
				{item.label?.securityRelevant ? <span className="rounded-sm bg-rose-600 px-1.5 py-0.5 text-xs font-medium text-white">{m.ANALYST_LOG_PANEL_SECURITY}</span> : null}
				{item.isNew ? <span className="rounded-sm bg-violet-100 px-1.5 py-0.5 text-xs text-violet-700 dark:bg-violet-950 dark:text-violet-300">{m.ANALYST_LOG_PANEL_NEW}</span> : null}
				{item.burst ? <span className="rounded-sm bg-orange-100 px-1.5 py-0.5 text-xs text-orange-700 dark:bg-orange-950 dark:text-orange-300">{m.ANALYST_LOG_PANEL_BURST}</span> : null}
				<span className="text-sm text-text-primary">{itemSentence(item)}</span>
			</div>
			{item.label?.nextStep ? (
				<p className="text-xs text-tertiary">
					{m.ANALYST_LOG_NEXT_STEP}: {item.label.nextStep}
				</p>
			) : null}
			<div className="flex flex-wrap items-center gap-3">
				{templateSearchText(item.template) ? (
					<button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => onShow(templateSearchText(item.template))}>
						{m.ANALYST_LOG_PANEL_OPEN}
					</button>
				) : null}
				<details className="text-xs text-tertiary">
					<summary className="cursor-pointer">{m.ANALYST_LOG_PANEL_DETAILS}</summary>
					<code className="mt-1 block break-all font-mono">{item.template}</code>
				</details>
			</div>
		</li>
	);
}

export default function NewPatterns({ onShow }: { onShow: (search: string) => void }) {
	const m = getMessage();
	const [minutes, setMinutes] = useState<DigestWindow>(10);
	const [digest, setDigest] = useState<LogPatternDigest | null>(null);
	const [error, setError] = useState(false);
	const [labeling, setLabeling] = useState(false);
	const [result, setResult] = useState<string | null>(null);
	const [showQuiet, setShowQuiet] = useState(false);

	const load = useCallback(async () => {
		setError(false);
		try {
			const res = await fetch(`/api/analyst/log-patterns?minutes=${minutes}`);
			const json = await res.json().catch(() => null);
			if (!res.ok || !json?.data) throw new Error("load");
			setDigest(json.data as LogPatternDigest);
		} catch {
			setError(true);
		}
	}, [minutes]);
	useEffect(() => {
		void load();
	}, [load]);

	const label = async () => {
		setLabeling(true);
		setResult(null);
		try {
			const res = await fetch("/api/analyst/log-patterns", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "label" }) });
			const json = await res.json().catch(() => null);
			setResult(typeof json?.data?.message === "string" ? json.data.message : typeof json?.err === "string" ? json.err : m.ANALYST_LOG_PANEL_ERROR);
			await load();
		} finally {
			setLabeling(false);
		}
	};

	if (error)
		return (
			<div role="alert" className="flex items-center gap-2 rounded-md border border-secondary p-3 text-sm text-tertiary">
				{m.ANALYST_LOG_PANEL_ERROR}
				<button type="button" className="font-medium text-primary hover:underline" onClick={() => void load()}>
					{m.ANALYST_LOG_PANEL_RETRY}
				</button>
			</div>
		);
	if (!digest) return <p className="p-3 text-sm text-tertiary">{m.ANALYST_LOG_PANEL_LOADING}</p>;

	const loud = digest.items.filter((i) => itemSeverity(i) !== "info");
	const quiet = digest.items.filter((i) => itemSeverity(i) === "info");
	const canLabel = digest.pendingLabels > 0 && !digest.notices.includes("analyst_off");
	return (
		<section aria-label={m.ANALYST_LOG_PANEL_TITLE} className="flex flex-col gap-2 rounded-lg border border-secondary p-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-col">
					<h3 className="text-sm font-semibold text-text-primary">{m.ANALYST_LOG_PANEL_TITLE}</h3>
					<p className="text-sm text-text-secondary">{digest.headline}</p>
				</div>
				<div className="flex items-center gap-2">
					{canLabel ? (
						<button type="button" disabled={labeling} onClick={() => void label()} className="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-white disabled:opacity-60">
							{labeling ? m.ANALYST_LOG_PANEL_LABELING : m.ANALYST_LOG_PANEL_LABEL_NOW(digest.pendingLabels)}
						</button>
					) : null}
					<div role="group" className="flex gap-1 rounded-md bg-bg-secondary p-0.5">
						{DIGEST_WINDOWS.map((w) => (
							<button key={w} type="button" aria-pressed={minutes === w} onClick={() => setMinutes(w)} className={`rounded px-2 py-0.5 text-xs ${minutes === w ? "bg-bg-primary text-text-primary shadow-xs" : "text-tertiary"}`}>
								{m.ANALYST_LOG_PANEL_WINDOW(w)}
							</button>
						))}
					</div>
				</div>
			</div>
			{result ? <p className="text-xs text-text-secondary">{result}</p> : null}
			{digest.notices.map((n) => (
				<p key={n} className="rounded-md bg-bg-secondary px-2 py-1 text-xs text-tertiary">
					{m.ANALYST_LOG_NOTICES[n]}
				</p>
			))}
			{loud.length ? (
				<ul className="flex flex-col gap-2">
					{loud.map((i) => (
						<Item key={i.hash} item={i} onShow={onShow} />
					))}
				</ul>
			) : null}
			{quiet.length ? (
				showQuiet ? (
					<ul className="flex flex-col gap-2">
						{quiet.map((i) => (
							<Item key={i.hash} item={i} onShow={onShow} />
						))}
					</ul>
				) : (
					<button type="button" className="self-start text-xs text-primary hover:underline" onClick={() => setShowQuiet(true)}>
						{m.ANALYST_LOG_PANEL_MORE_QUIET(quiet.length)}
					</button>
				)
			) : null}
		</section>
	);
}
