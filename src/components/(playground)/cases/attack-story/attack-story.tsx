"use client";

/**
 * SHIELD: AI attack story — Security → Cases → a case → Attack story. How the
 * attack went, step by step: a vertical timeline of entry, reconnaissance,
 * exploitation, what was reached, data touched, agents and tools, and the
 * outcome, each with its evidence (opened in a side panel here, never in
 * another workspace), its MITRE ATT&CK technique, a confidence and an
 * estimated cost; and a compact path graph. "Build attack story" runs the AI
 * investigator on demand. "Block this" and "Challenge" go through the response
 * rules' guardrails on the server; "Open case note" adds a comment. Every
 * action is checked again on the server.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { TextArea } from "@/components/base/textarea/textarea";
import { useAlertsData } from "@/components/(playground)/alerts/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { formatUsd } from "@/lib/platform/analyst/case-investigation/attack-story/layout";
import type { AttackStoryView, StoryAction, StoryConfidence, StoryCost, StoryEvidence, StoryStep } from "@/lib/platform/analyst/case-investigation/attack-story/types";
import { RESPONSE_DEFAULTS } from "@/lib/platform/response-rules/shared";
import { formatDateTime } from "@/utils/date";
import { casesApi } from "../parts";
import EvidencePanel from "./evidence-panel";
import PathGraph from "./path-graph";
// SHIELD: cost behind everything — the story's figures as every cost figure shows (the cases list reads the same totals).
import CostChip from "@/components/(playground)/cost/cost-chip";
import { caseCostOf, storyCostOf } from "@/lib/platform/cost/story-cost";

const POLL_MS = 15_000;
const WINDOWS = [1, 2, 6, 12] as const;
const CONFIDENCE_COLOR: Record<StoryConfidence, "success" | "warning" | "gray"> = { high: "success", medium: "warning", low: "gray" };

const SECTION = "flex flex-col gap-3 rounded-xl bg-bg-primary p-4 ring-1 ring-border-secondary";

export function costLine(cost: StoryCost): string {
	const m = getMessage();
	return m.ATTACK_STORY_COST_LINE(formatUsd(cost.aiUsd), cost.aiTokens, cost.computeUsd === null ? null : formatUsd(cost.computeUsd), cost.serverMs);
}

export default function AttackStory({ caseId }: { caseId: string }) {
	const m = getMessage();
	const url = `/api/cases/${encodeURIComponent(caseId)}/attack-story`;
	const [load, reload, update] = useAlertsData<AttackStoryView>(url);
	const [hours, setHours] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const [open, setOpen] = useState<StoryEvidence | null>(null);
	const view = load.state === "ready" ? load.data : null;
	const working = view?.status === "pending" || view?.status === "running";

	useEffect(() => {
		if (!working) return;
		const timer = setInterval(() => {
			casesApi<AttackStoryView>(url)
				.then((fresh) => update(() => fresh))
				.catch(() => undefined);
		}, POLL_MS);
		return () => clearInterval(timer);
	}, [working, url, update]);

	const windowHours = hours ?? view?.windowHours ?? 2;

	const build = useCallback(async () => {
		setBusy(true);
		try {
			const fresh = await casesApi<AttackStoryView>(url, { method: "POST", body: JSON.stringify({ windowHours }) });
			toast.success(m.ATTACK_STORY_QUEUED, { id: "attack-story" });
			update(() => fresh);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ATTACK_STORY_BUILD_FAILED, { id: "attack-story" });
		} finally {
			setBusy(false);
		}
	}, [url, windowHours, update, m]);

	if (load.state === "loading")
		return (
			<div className={SECTION}>
				<Loader2 className="h-4 w-4 animate-spin text-tertiary" aria-hidden />
			</div>
		);
	if (load.state === "forbidden") return <div className={`${SECTION} text-sm text-tertiary`}>{load.message}</div>;
	if (load.state === "error" || !view)
		return (
			<div className={SECTION}>
				<p className="text-sm text-error-primary">{load.state === "error" ? load.message : m.ATTACK_STORY_LOAD_FAILED}</p>
				<div>
					<Button size="sm" color="secondary" onPress={reload}>
						{m.ATTACK_STORY_RETRY}
					</Button>
				</div>
			</div>
		);

	const story = view.story;
	const why = view.reason ? m.ATTACK_STORY_REASON_LABELS[view.reason] ?? view.reason : "";

	return (
		<div className="flex flex-col gap-4" data-testid="attack-story">
			<div className={SECTION}>
				<div className="flex flex-wrap items-center gap-3">
					<div className="flex flex-col">
						<h2 className="text-md font-semibold text-text-primary">{m.ATTACK_STORY_PAGE_TITLE}</h2>
						{story ? <span className="text-xs text-tertiary">{m.ATTACK_STORY_BUILT_AT(formatDateTime(story.builtAt), view.windowHours)}</span> : null}
					</div>
					{view.canBuild && !working ? (
						<div className="ml-auto flex flex-wrap items-center gap-2">
							<span className="text-xs text-tertiary" id="attack-story-window">
								{m.ATTACK_STORY_WINDOW_LABEL}
							</span>
							<div role="group" aria-labelledby="attack-story-window" className="flex gap-1">
								{WINDOWS.map((h) => (
									<Button key={h} size="xs" color={h === windowHours ? "primary" : "secondary"} onPress={() => setHours(h)} aria-pressed={h === windowHours}>
										{m.ATTACK_STORY_WINDOW_OPTION(h)}
									</Button>
								))}
							</div>
							<DemoReadOnly>
								<Button size="sm" color="primary" isLoading={busy} onPress={build}>
									{story ? m.ATTACK_STORY_REBUILD : m.ATTACK_STORY_BUILD}
								</Button>
							</DemoReadOnly>
						</div>
					) : null}
				</div>
				{working ? (
					<p className="flex items-center gap-1.5 text-sm text-secondary">
						<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
						{view.status === "pending" ? m.ATTACK_STORY_PENDING : m.ATTACK_STORY_RUNNING}
					</p>
				) : null}
				{view.status === "none" ? <p className="text-sm text-tertiary">{view.canBuild ? m.ATTACK_STORY_NONE : m.ATTACK_STORY_NONE_READ_ONLY}</p> : null}
				{view.status === "skipped" ? <p className="text-sm text-tertiary">{m.ATTACK_STORY_SKIPPED(why)}</p> : null}
				{view.status === "failed" ? <p className="text-sm text-error-primary">{m.ATTACK_STORY_FAILED(why)}</p> : null}
				{story ? (
					<>
						<p className="text-sm text-text-primary">{story.summary}</p>
						<p className="text-xs text-tertiary">
							{story.narratedBy === "ai" ? m.ATTACK_STORY_NARRATED_AI : `${m.ATTACK_STORY_NARRATED_RECORDS}${why ? ` ${why}.` : ""}`}
							{story.dropped ? ` ${m.ATTACK_STORY_DROPPED(story.dropped)}` : ""}
						</p>
						{story.truncated ? <p className="text-xs text-warning-primary">{m.ATTACK_STORY_TRUNCATED}</p> : null}
						{story.client ? (
							<div className="flex flex-wrap items-center gap-2 text-sm" data-testid="attack-story-client">
								<span className="text-tertiary">{m.ATTACK_STORY_CLIENT}</span>
								<Badge color="error" size="sm">
									{view.clientAddress ?? story.client.network}
								</Badge>
								{story.client.kind ? <Badge size="sm">{story.client.kind}</Badge> : null}
								{story.client.country ? <Badge size="sm">{story.client.country}</Badge> : null}
								{story.client.isSubject ? <span className="text-xs text-tertiary">{m.ATTACK_STORY_CLIENT_SUBJECT}</span> : null}
								{!story.client.byAddress ? <span className="text-xs text-tertiary">{m.ATTACK_STORY_CLIENT_NETWORK_ONLY}</span> : null}
							</div>
						) : null}
						{story.steps.length ? (
							<p className="text-xs text-tertiary">
								<span className="font-medium text-secondary">{m.ATTACK_STORY_COST_TOTAL}: </span>
								{(() => {
									const total = caseCostOf(story);
									return total ? <CostChip cost={total} className="mr-1.5 align-middle" /> : null;
								})()}
								{costLine(story.totals)}
								{story.totals.computeUsd === null ? ` ${m.ATTACK_STORY_COST_NO_COMPUTE}` : ""}
							</p>
						) : null}
					</>
				) : null}
			</div>

			{story && story.path.nodes.length ? (
				<div className={SECTION}>
					<h3 className="text-sm font-semibold text-text-primary">{m.ATTACK_STORY_PATH_TITLE}</h3>
					<PathGraph path={story.path} />
				</div>
			) : null}

			{story && story.steps.length ? (
				<div className={SECTION}>
					<h3 className="text-sm font-semibold text-text-primary">{m.ATTACK_STORY_STEPS_TITLE}</h3>
					{view.canAct ? <p className="text-xs text-tertiary">{m.ATTACK_STORY_ACT_HINT(RESPONSE_DEFAULTS.blockTtlMinutes)}</p> : null}
					<ol className="relative flex flex-col gap-5 border-l border-border-secondary pl-5" data-testid="attack-story-steps">
						{story.steps.map((step) => (
							<StepItem key={step.id} caseId={caseId} step={step} canAct={view.canAct} canNote={view.canBuild} onOpen={setOpen} />
						))}
					</ol>
				</div>
			) : null}

			<EvidencePanel caseId={caseId} evidence={open} onClose={() => setOpen(null)} />
		</div>
	);
}

function StepItem({ caseId, step, canAct, canNote, onOpen }: { caseId: string; step: StoryStep; canAct: boolean; canNote: boolean; onOpen: (e: StoryEvidence) => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState<StoryAction | "note" | null>(null);
	const [note, setNote] = useState<string | null>(null);

	const act = async (action: StoryAction) => {
		setBusy(action);
		try {
			const res = await casesApi<{ outcome: string; existing: boolean; network: string }>(`/api/cases/${encodeURIComponent(caseId)}/attack-story/actions`, {
				method: "POST",
				body: JSON.stringify({ stepId: step.id, action }),
			});
			toast.success(res.existing ? m.ATTACK_STORY_ALREADY_ACTIVE(res.network) : action === "block" ? m.ATTACK_STORY_BLOCKED(res.network) : m.ATTACK_STORY_CHALLENGED(res.network), { id: "attack-story-act" });
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ATTACK_STORY_ACT_FAILED, { id: "attack-story-act" });
		} finally {
			setBusy(null);
		}
	};

	const saveNote = async () => {
		if (!note?.trim()) return;
		setBusy("note");
		try {
			await casesApi(`/api/cases/${encodeURIComponent(caseId)}/comments`, { method: "POST", body: JSON.stringify({ body: note.trim() }) });
			toast.success(m.ATTACK_STORY_NOTE_SAVED, { id: "attack-story-note" });
			setNote(null);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ATTACK_STORY_NOTE_FAILED, { id: "attack-story-note" });
		} finally {
			setBusy(null);
		}
	};

	return (
		<li className="relative flex flex-col gap-2" data-testid={`attack-story-step-${step.stage}`}>
			<span className="absolute top-1.5 -left-[25px] h-2.5 w-2.5 rounded-full bg-brand-solid ring-4 ring-bg-primary" aria-hidden />
			<div className="flex flex-wrap items-center gap-2">
				<Badge type="color" size="sm" color="brand">
					{m.ATTACK_STORY_STAGE_LABELS[step.stage]}
				</Badge>
				<span className="text-sm font-semibold text-text-primary">{step.title}</span>
				<span className="text-xs tabular-nums text-tertiary">{formatDateTime(step.at)}</span>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<Badge type="modern" size="sm">
					{m.ATTACK_STORY_MITRE(step.tactic.id, step.tactic.name, step.technique.id, step.technique.name)}
				</Badge>
				<Badge type="pill-color" size="sm" color={CONFIDENCE_COLOR[step.confidence]}>
					{m.ATTACK_STORY_CONFIDENCE_LABELS[step.confidence]}
				</Badge>
			</div>
			{step.narrative ? <p className="text-sm text-secondary">{step.narrative}</p> : null}
			<p className="text-xs text-tertiary">
				{(() => {
					const cost = storyCostOf(step.cost);
					return cost ? <CostChip cost={cost} className="mr-1.5 align-middle" /> : null;
				})()}
				{costLine(step.cost)}
			</p>
			<div className="flex flex-col gap-1">
				<span className="text-xs font-medium text-secondary">{m.ATTACK_STORY_EVIDENCE}</span>
				<ul className="flex flex-col gap-0.5">
					{step.evidence.map((e) => (
						<li key={e.ref}>
							<button type="button" className="text-left text-xs text-brand-secondary underline-offset-2 hover:underline focus:outline-hidden focus-visible:underline" onClick={() => onOpen(e)}>
								<span className="font-medium">{m.ATTACK_STORY_EVIDENCE_KIND_LABELS[e.kind]}</span> · {e.label} · <span className="tabular-nums">{formatDateTime(e.at)}</span>
							</button>
						</li>
					))}
				</ul>
			</div>
			{canAct || canNote ? (
				<div className="flex flex-wrap gap-2">
					{canAct ? (
						<DemoReadOnly>
							<Button size="xs" color="primary-destructive" isLoading={busy === "block"} isDisabled={!!busy} onPress={() => act("block")}>
								{m.ATTACK_STORY_BLOCK}
							</Button>
						</DemoReadOnly>
					) : null}
					{canAct ? (
						<DemoReadOnly>
							<Button size="xs" color="secondary" isLoading={busy === "challenge"} isDisabled={!!busy} onPress={() => act("challenge")}>
								{m.ATTACK_STORY_CHALLENGE}
							</Button>
						</DemoReadOnly>
					) : null}
					{canNote && note === null ? (
						<Button size="xs" color="tertiary" onPress={() => setNote(m.ATTACK_STORY_NOTE_PREFILL(step.title, step.technique.id, formatDateTime(step.at)))}>
							{m.ATTACK_STORY_NOTE}
						</Button>
					) : null}
				</div>
			) : null}
			{note !== null ? (
				<div className="flex flex-col gap-2">
					<TextArea label={m.ATTACK_STORY_NOTE_LABEL} value={note} onChange={setNote} rows={3} />
					<div className="flex gap-2">
						<DemoReadOnly>
							<Button size="xs" color="primary" isLoading={busy === "note"} isDisabled={!note.trim()} onPress={saveNote}>
								{m.ATTACK_STORY_NOTE_SAVE}
							</Button>
						</DemoReadOnly>
						<Button size="xs" color="tertiary" onPress={() => setNote(null)}>
							{m.ATTACK_STORY_NOTE_CANCEL}
						</Button>
					</div>
				</div>
			) : null}
		</li>
	);
}
