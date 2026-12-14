"use client";

// SHIELD: AI Defense — "Suggested changes" on the Rules page: likely false
// positives to exclude, missing blocks and virtual patches, most severe first,
// each in one plain sentence with its replay over the last 24 hours ("would
// have blocked 412 attacks and 3 likely real users") and one next action:
// review it as a draft. Nothing is applied here; the draft is saved through
// the rule editor like any other change.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import getMessage from "@/constants/messages";
import type { SecurityRule } from "@/lib/security/rules/model";
import type { Proposal, ProposalsView, ReplayView } from "@/lib/security/waf-tuning/types";

const SEVERITY_CLASS = {
	critical: "bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300",
	warning: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
	info: "bg-bg-secondary text-tertiary",
} as const;

function Replay({ replay }: { replay: ReplayView }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	return (
		<div className="text-xs text-text-secondary">
			<span>{replay.sentence}</span>{" "}
			{replay.realUserSamples.length ? (
				<button type="button" className="font-medium text-primary hover:underline" onClick={() => setOpen((v) => !v)}>
					{m.WAF_TUNING_PANEL_SEE_USERS(replay.realUsers)}
				</button>
			) : null}
			{open ? (
				<ul className="mt-1 list-disc pl-5 text-tertiary">
					{replay.realUserSamples.map((s, i) => (
						<li key={`${s.client}-${i}`}>
							{s.client}
							{s.country ? ` (${s.country})` : ""}: {s.requests.toLocaleString("en-US")}
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}

function Row({ p, canManage, onReview }: { p: Proposal; canManage: boolean; onReview: (rule: SecurityRule) => void }) {
	const m = getMessage();
	const [replay, setReplay] = useState<ReplayView | null>(p.replay);
	const [busy, setBusy] = useState(false);
	const runReplay = async () => {
		setBusy(true);
		try {
			const res = await fetch("/api/security/rules/replay", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rule: p.rule }) });
			const json = await res.json().catch(() => null);
			if (res.ok && json?.replay) setReplay(json.replay as ReplayView);
		} finally {
			setBusy(false);
		}
	};
	return (
		<li className="flex flex-col gap-1.5 rounded-md border border-secondary p-3">
			<div className="flex flex-wrap items-center gap-2">
				<span className={`rounded-sm px-1.5 py-0.5 text-xs font-medium ${SEVERITY_CLASS[p.severity]}`}>{m.WAF_TUNING_SEVERITY_LABELS[p.severity]}</span>
				<span className="rounded-sm bg-bg-secondary px-1.5 py-0.5 text-xs text-tertiary">{m.WAF_TUNING_KIND_LABELS[p.kind]}</span>
				<span className="text-sm text-text-primary">{p.headline}</span>
			</div>
			{replay ? (
				<Replay replay={replay} />
			) : (
				<button type="button" disabled={busy} className="self-start text-xs text-primary hover:underline disabled:opacity-60" onClick={() => void runReplay()}>
					{busy ? m.WAF_TUNING_PANEL_REPLAYING : m.WAF_TUNING_PANEL_REPLAY}
				</button>
			)}
			<div className="flex flex-wrap items-center gap-3">
				<button type="button" disabled={!canManage} title={canManage ? undefined : m.WAF_TUNING_PANEL_READ_ONLY} className="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50" onClick={() => onReview(p.rule)}>
					{m.WAF_TUNING_PANEL_REVIEW}
				</button>
				<Link className="text-xs font-medium text-primary hover:underline" href={p.evidenceHref}>
					{m.WAF_TUNING_PANEL_EVIDENCE}
				</Link>
				<details className="text-xs text-tertiary">
					<summary className="cursor-pointer">{m.WAF_TUNING_PANEL_DETAILS}</summary>
					<p className="mt-1">{p.reason}</p>
					<ul className="mt-1">
						{p.evidence.map((e) => (
							<li key={e.label}>
								{e.label}: {e.value.toLocaleString("en-US")}
							</li>
						))}
					</ul>
				</details>
			</div>
		</li>
	);
}

export default function SuggestedChanges({ canManage, onReview }: { canManage: boolean; onReview: (rule: SecurityRule) => void }) {
	const m = getMessage();
	const [view, setView] = useState<ProposalsView | null>(null);
	const [error, setError] = useState(false);
	const [open, setOpen] = useState(true);
	const load = useCallback(async () => {
		setError(false);
		try {
			const res = await fetch("/api/security/rules/proposals");
			const json = await res.json().catch(() => null);
			if (!res.ok || !json || !Array.isArray(json.proposals)) throw new Error("load");
			setView(json as ProposalsView);
		} catch {
			setError(true);
		}
	}, []);
	useEffect(() => {
		void load();
	}, [load]);

	if (error)
		return (
			<p role="alert" className="flex items-center gap-2 text-sm text-tertiary">
				{m.WAF_TUNING_PANEL_ERROR}
				<button type="button" className="font-medium text-primary hover:underline" onClick={() => void load()}>
					{m.WAF_TUNING_PANEL_RETRY}
				</button>
			</p>
		);
	if (!view) return <p className="text-sm text-tertiary">{m.WAF_TUNING_PANEL_LOADING}</p>;
	return (
		<section aria-label={m.WAF_TUNING_PANEL_TITLE} className="flex flex-col gap-2 rounded-xl bg-bg-primary p-3 ring-1 ring-border-secondary">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-col">
					<h3 className="text-sm font-semibold text-text-primary">{m.WAF_TUNING_PANEL_TITLE}</h3>
					<p className="text-sm text-text-secondary">{view.headline}</p>
				</div>
				{view.proposals.length ? (
					<button type="button" className="text-xs text-primary hover:underline" onClick={() => setOpen((v) => !v)}>
						{open ? m.WAF_TUNING_PANEL_HIDE : m.WAF_TUNING_PANEL_SHOW(view.proposals.length)}
					</button>
				) : null}
			</div>
			{view.unavailable.map((u) => (
				<p key={u} className="rounded-md bg-bg-secondary px-2 py-1 text-xs text-tertiary">
					{m.WAF_TUNING_UNAVAILABLE[u]}
				</p>
			))}
			{open && view.proposals.length ? (
				<>
					<p className="text-xs text-tertiary">{canManage ? m.WAF_TUNING_PANEL_NEVER_APPLIED : m.WAF_TUNING_PANEL_READ_ONLY}</p>
					<ul className="flex flex-col gap-2">
						{view.proposals.map((p) => (
							<Row key={p.id} p={p} canManage={canManage} onReview={onReview} />
						))}
					</ul>
				</>
			) : null}
		</section>
	);
}
