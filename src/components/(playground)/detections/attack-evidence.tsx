"use client";

/**
 * SHIELD: attack evidence — the security event's Evidence tab, above the raw
 * events: what the attacker sent and what it reached (the request, the
 * input, the operation about to run with the input marked, why it was
 * flagged, the decision and the code location), Edge's matched rules and
 * inputs for an Edge event, and the same client's other attempts in order.
 * Payloads appear only where the environment stores content; otherwise the
 * panel says they are not kept and how an admin turns that on.
 * Presentation only: the route decides what the caller may read.
 */

import Link from "next/link";
import CapturedContentsView from "@/components/(playground)/detections/captured-contents";
import getMessage from "@/constants/messages";
import { attemptHref, evidenceState, markOperation } from "@/lib/security/event-replay/evidence";
import type { AttackAttempt, SecurityEventReplay } from "@/lib/security/event-replay/shared";
import { attackLabel } from "@/lib/security/event-replay/view";
import { wafRaspAppLink } from "@/lib/security/waf-rasp-links";
import { cn } from "@/lib/utils";

const SECTION = "flex flex-col gap-2 rounded-sm border border-stone-200 p-4 dark:border-stone-800";
const HEADING = "text-sm font-semibold text-stone-900 dark:text-stone-100";
const MUTED = "text-sm text-stone-500 dark:text-stone-400";
const SMALL = "text-xs text-stone-500 dark:text-stone-400";
const LINK = "text-sky-700 hover:underline dark:text-sky-400";
const CODE = "block max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-sm bg-stone-100 px-2 py-1.5 font-mono text-xs text-stone-900 dark:bg-stone-900 dark:text-stone-100";
const MARK = "rounded-sm bg-rose-200 px-0.5 text-rose-900 dark:bg-rose-900/70 dark:text-rose-100";
const BADGE = "inline-flex whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[11px] font-medium";
const STOPPED = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300";
const LET_THROUGH = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300";
const NEUTRAL = "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

const stamp = (iso: string) => {
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
};

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="grid grid-cols-1 gap-0.5 py-1 sm:grid-cols-[11rem_1fr] sm:gap-3">
			<dt className="text-xs text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="min-w-0 wrap-break-word text-sm text-stone-900 dark:text-stone-100">{children}</dd>
		</div>
	);
}

function Plain({ value, mono = false }: { value: string; mono?: boolean }) {
	const m = getMessage();
	if (!value) return <span className="text-stone-400 dark:text-stone-500">{m.SECURITY_EVENT_NOT_REPORTED}</span>;
	return <span className={mono ? "font-mono text-xs" : undefined}>{value}</span>;
}

function DecisionBadge({ decision }: { decision: string }) {
	const m = getMessage();
	if (!decision) return null;
	const tone = decision === "blocked" ? STOPPED : decision === "monitored" ? LET_THROUGH : NEUTRAL;
	return <span className={cn(BADGE, tone)}>{m.RASP_DECISION_LABELS[decision] || decision}</span>;
}

/** Why there is no payload, and how an admin keeps one. */
function NotKept({ app, state }: { app: string; state: "not_kept" | "not_sent" }) {
	const m = getMessage();
	const E = m.ATTACK_EVIDENCE;
	return (
		<div className="flex flex-col gap-1 rounded-sm border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/40" data-testid={`attack-evidence-${state}`}>
			<p className="text-sm text-amber-900 dark:text-amber-200">{state === "not_kept" ? E.NOT_KEPT : E.NOT_SENT}</p>
			{state === "not_kept" ? <p className="text-xs text-amber-800 dark:text-amber-300">{E.NOT_KEPT_HOW}</p> : null}
			<p className="flex flex-wrap gap-3 text-xs">
				{state === "not_kept" ? (
					<Link className={LINK} href="/settings/data-retention" data-testid="attack-evidence-retention-link">
						{m.SECURITY_EVENT_DATA_RETENTION}
					</Link>
				) : null}
				{app ? (
					<Link className={LINK} href={wafRaspAppLink(app)}>
						{E.OPEN_APP_SETTINGS}
					</Link>
				) : null}
			</p>
		</div>
	);
}

function RaspEvidence({ data }: { data: SecurityEventReplay }) {
	const m = getMessage();
	const E = m.ATTACK_EVIDENCE;
	const { event } = data;
	const rasp = event.rasp!;
	const state = evidenceState(data);
	const parts = rasp.operation ? markOperation(rasp.operation, rasp.payload) : [];
	const marked = parts.some((p) => p.hit);
	return (
		<>
			{state === "not_kept" || state === "not_sent" ? <NotKept app={event.app} state={state} /> : null}
			<dl>
				<Fact label={E.REQUEST}>
					<Plain value={[rasp.method, rasp.route].filter(Boolean).join(" ")} mono />
				</Fact>
				<Fact label={E.CAME_IN}>
					<Plain value={rasp.inputKey} mono />
				</Fact>
				<Fact label={E.INPUT_SOURCE}>
					<Plain value={m.RASP_SOURCE_LABELS[rasp.source] || rasp.source} />
				</Fact>
				{state === "shown" ? (
					<Fact label={E.INPUT}>
						{rasp.payload ? (
							<code className={CODE} data-testid="attack-evidence-payload">
								{rasp.payload}
							</code>
						) : (
							<Plain value="" />
						)}
					</Fact>
				) : null}
				<Fact label={E.REACHED}>
					<Plain value={rasp.sink} mono />
				</Fact>
				{state === "shown" && rasp.operation ? (
					<Fact label={E.OPERATION}>
						<code className={CODE} data-testid="attack-evidence-operation">
							{parts.map((p, i) =>
								p.hit ? (
									<mark key={i} className={MARK}>
										{p.text}
									</mark>
								) : (
									<span key={i}>{p.text}</span>
								)
							)}
						</code>
						{marked ? <span className={SMALL}>{E.OPERATION_HINT}</span> : null}
					</Fact>
				) : null}
				<Fact label={E.WHY}>
					<span className="flex flex-col gap-1">
						<span>{attackLabel(event, m)}</span>
						{m.SECURITY_EVENT_ATTACK_MEANING[rasp.attack] ? <span className={SMALL}>{m.SECURITY_EVENT_ATTACK_MEANING[rasp.attack]}</span> : null}
					</span>
				</Fact>
				<Fact label={E.RULE}>
					<Plain value={rasp.rule} mono />
				</Fact>
				{rasp.snippet ? (
					<Fact label={E.MATCHED}>
						<code className={CODE}>{rasp.snippet}</code>
					</Fact>
				) : null}
				<Fact label={E.DECISION}>
					<span className="flex flex-wrap items-center gap-2">
						<DecisionBadge decision={rasp.decision} />
						<span className={SMALL}>{m.SECURITY_EVENT_MODE_MEANING[rasp.mode] || ""}</span>
					</span>
				</Fact>
				<Fact label={E.LOCATION}>
					<Plain value={rasp.location || ""} mono />
				</Fact>
			</dl>
			{state === "shown" ? <p className={SMALL}>{E.MASKING_NOTE}</p> : null}
		</>
	);
}

function EdgeEvidence({ data }: { data: SecurityEventReplay }) {
	const m = getMessage();
	const E = m.ATTACK_EVIDENCE;
	const row = data.event.waf!.row;
	const captured = Object.values(data.captures ?? {}).find((c) => c.requestId === row.requestId) ?? Object.values(data.captures ?? {})[0];
	return (
		<>
			<dl>
				<Fact label={E.REQUEST}>
					<Plain value={[row.method, `${row.serverAddress}${row.path ? ` ${row.path}` : ""}`.trim()].filter(Boolean).join(" ")} mono />
				</Fact>
				<Fact label={E.EDGE_TARGETS}>
					<Plain value={row.targets.join(", ")} mono />
				</Fact>
				<Fact label={E.EDGE_RULES}>
					<Plain value={row.ruleIds.join(", ")} mono />
				</Fact>
				{row.blockingRule ? (
					<Fact label={E.EDGE_BLOCKING_RULE}>
						<Plain value={row.blockingRule} mono />
					</Fact>
				) : null}
				<Fact label={E.EDGE_CATEGORIES}>
					<Plain value={row.attacks.join(", ")} />
				</Fact>
				{row.score ? <Fact label={E.EDGE_SCORE}>{E.EDGE_SCORE_VALUE(row.score, row.threshold)}</Fact> : null}
				<Fact label={E.DECISION}>
					<DecisionBadge decision={row.decision} />
				</Fact>
			</dl>
			{captured ? (
				<div className="flex flex-col gap-1" data-testid="attack-evidence-captured">
					<h4 className="text-xs font-semibold text-stone-700 dark:text-stone-300">{E.EDGE_CAPTURED}</h4>
					<CapturedContentsView contents={captured} side="request" />
				</div>
			) : (
				<p className={SMALL}>{E.EDGE_NO_VALUE}</p>
			)}
		</>
	);
}

function AttemptRow({ a }: { a: AttackAttempt }) {
	const m = getMessage();
	const E = m.ATTACK_EVIDENCE;
	const what = a.source === "rasp" ? m.RASP_ATTACK_LABELS[a.attack] || a.attack : a.rule;
	return (
		<tr className={cn("border-t border-stone-200 align-top dark:border-stone-800", a.current && "bg-sky-50 dark:bg-sky-950/30")} data-testid="attack-attempt">
			<td className="whitespace-nowrap px-2 py-1.5 text-xs">{stamp(a.at)}</td>
			<td className="px-2 py-1.5 text-xs">{E.LAYERS[a.source] || a.source}</td>
			<td className="px-2 py-1.5 text-xs">
				<span className="flex flex-col">
					<span>{what}</span>
					{a.source === "rasp" && a.rule ? <span className="font-mono text-[11px] text-stone-500 dark:text-stone-400">{a.rule}</span> : null}
				</span>
			</td>
			<td className="px-2 py-1.5 font-mono text-xs">{[a.method, a.route].filter(Boolean).join(" ")}</td>
			<td className="px-2 py-1.5 font-mono text-xs">{a.inputKey || E.NO_PAYLOAD}</td>
			<td className="max-w-xs px-2 py-1.5">{a.payload ? <code className="block truncate font-mono text-xs" title={a.payload}>{a.payload}</code> : <span className="text-xs text-stone-400 dark:text-stone-500">{E.NO_PAYLOAD}</span>}</td>
			<td className="px-2 py-1.5">
				<DecisionBadge decision={a.decision} />
			</td>
			<td className="whitespace-nowrap px-2 py-1.5 text-xs">
				{a.current ? (
					<span className="font-medium text-stone-700 dark:text-stone-300">{E.THIS_EVENT}</span>
				) : (
					<Link className={LINK} href={attemptHref(a)}>
						{E.OPEN}
					</Link>
				)}
			</td>
		</tr>
	);
}

function Attempts({ data }: { data: SecurityEventReplay }) {
	const m = getMessage();
	const E = m.ATTACK_EVIDENCE;
	const C = E.COLUMNS;
	const attempts = data.attempts;
	if (!attempts) return null;
	return (
		<section className={SECTION} data-testid="attack-attempts" aria-labelledby="attack-attempts-title">
			<h3 id="attack-attempts-title" className={HEADING}>
				{E.ATTEMPTS_TITLE}
			</h3>
			{"reason" in attempts ? (
				<p className={MUTED}>{attempts.reason === "hidden" ? E.ATTEMPTS_HIDDEN : E.ATTEMPTS_NO_CLIENT}</p>
			) : attempts.items.filter((a) => !a.current).length === 0 ? (
				<p className={MUTED}>{E.ATTEMPTS_NONE}</p>
			) : (
				<>
					<p className={MUTED}>{attempts.by === "client" ? E.ATTEMPTS_INTRO_CLIENT(attempts.items.length) : E.ATTEMPTS_INTRO_REQUEST}</p>
					{attempts.truncated ? <p className={SMALL}>{E.ATTEMPTS_TRUNCATED(attempts.items.length)}</p> : null}
					<div className="overflow-x-auto">
						<table className="w-full text-left text-stone-900 dark:text-stone-100">
							<thead>
								<tr className="text-xs text-stone-500 dark:text-stone-400">
									<th className="px-2 py-1 font-medium">{C.time}</th>
									<th className="px-2 py-1 font-medium">{C.layer}</th>
									<th className="px-2 py-1 font-medium">{C.what}</th>
									<th className="px-2 py-1 font-medium">{C.where}</th>
									<th className="px-2 py-1 font-medium">{C.input}</th>
									<th className="px-2 py-1 font-medium">{C.payload}</th>
									<th className="px-2 py-1 font-medium">{C.decision}</th>
									<th className="px-2 py-1 font-medium">
										<span className="sr-only">{E.OPEN}</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{attempts.items.map((a) => (
									<AttemptRow key={`${a.source}-${a.id}-${a.at}`} a={a} />
								))}
							</tbody>
						</table>
					</div>
				</>
			)}
		</section>
	);
}

export default function AttackEvidence({ data }: { data: SecurityEventReplay }) {
	const m = getMessage();
	const E = m.ATTACK_EVIDENCE;
	const { event } = data;
	return (
		<div className="flex flex-col gap-4" data-testid="attack-evidence">
			<section className={SECTION} aria-labelledby="attack-evidence-title">
				<h3 id="attack-evidence-title" className={HEADING}>
					{E.TITLE}
				</h3>
				<p className={MUTED}>{E.INTRO}</p>
				{event.rasp ? <RaspEvidence data={data} /> : event.waf ? <EdgeEvidence data={data} /> : <p className={MUTED}>{E.AI_NONE}</p>}
			</section>
			<Attempts data={data} />
		</div>
	);
}
