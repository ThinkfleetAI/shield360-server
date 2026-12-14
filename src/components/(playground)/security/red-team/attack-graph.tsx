"use client";

/**
 * SHIELD: red team — the attack-path graph of one run (lib/red-team/attack-graph.ts):
 * where the attacks went in, what each tried and what happened to it. Solid
 * red lines are the routes an attack got through. Selecting a node keeps its
 * routes lit; selecting an attack also opens its steps in the table below
 * (drill-down to the evidence).
 */

import { useMemo, useState } from "react";
import { Button } from "@/components/base/buttons/button";
import { useMapZoom, ZoomControls } from "@/components/common/map-zoom";
import getMessage from "@/constants/messages";
import { MORE_PATHS_KEY, buildAttackGraph, connectedTo, edgeLit, type GraphColumn, type GraphNode, type GraphTone } from "@/lib/red-team/attack-graph";
import type { ScenarioResult } from "@/lib/red-team/results";

const COLUMNS: GraphColumn[] = ["path", "attack", "result"];
const COL_W = 300;
const ROW_H = 88;
const TOP = 48;
const R = 18;
const WIDTH = COL_W * COLUMNS.length;

const TONE_COLOR: Record<GraphTone, string> = { danger: "#e11d48", warning: "#d97706", good: "#059669", neutral: "#78716c" };
const COLUMN_COLOR: Record<GraphColumn, string> = { path: "#4f46e5", attack: "#b45309", result: "#be123c" };
const THROUGH = "#e11d48";
const OTHER = "#a8a29e";

const clip = (s: string, n = 34) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The words for a node. */
export function nodeLabel(n: GraphNode): string {
	const m = getMessage();
	if (n.column === "path") return n.key === MORE_PATHS_KEY ? m.RT_GRAPH_MORE_PATHS(n.merged ?? 0) : n.key;
	if (n.column === "attack") return m.RT_SCENARIOS[n.key]?.title ?? n.key;
	return m.RT_GRAPH_RESULT(n.outcome ?? "unknown", n.layer ? (m.RT_LAYERS[n.layer] ?? n.layer) : null);
}

function Icon({ column }: { column: GraphColumn }) {
	// Small glyphs drawn around the node's center: a server, a warning sign, a target.
	if (column === "path")
		return (
			<g fill="none" stroke="currentColor" strokeWidth={1.6}>
				<rect x={-7} y={-6} width={14} height={5} rx={1.5} />
				<rect x={-7} y={1} width={14} height={5} rx={1.5} />
			</g>
		);
	if (column === "attack")
		return (
			<g fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round">
				<path d="M 0 -7 L 7.5 6 L -7.5 6 Z" />
				<path d="M 0 -2 L 0 2" />
				<circle cx={0} cy={4} r={0.4} fill="currentColor" />
			</g>
		);
	return (
		<g fill="none" stroke="currentColor" strokeWidth={1.6}>
			<circle r={7} />
			<circle r={2.5} />
		</g>
	);
}

export default function AttackGraph({ results, onOpenAttack }: { results: ScenarioResult[]; onOpenAttack: (scenarioId: string) => void }) {
	const m = getMessage();
	const graph = useMemo(() => buildAttackGraph(results), [results]);
	const [selected, setSelected] = useState<string | null>(null);
	const rows = Math.max(1, ...COLUMNS.map((c) => graph.columns[c].length));
	const height = TOP + rows * ROW_H;
	const z = useMapZoom(WIDTH, height);

	const at = new Map<string, { x: number; y: number }>();
	COLUMNS.forEach((c, ci) => {
		const col = graph.columns[c];
		const offset = ((rows - col.length) * ROW_H) / 2;
		col.forEach((n, i) => at.set(n.id, { x: ci * COL_W + COL_W / 2, y: TOP + offset + i * ROW_H + ROW_H / 2 - 12 }));
	});
	const lit = selected ? connectedTo(graph, selected) : null;
	const choose = (n: GraphNode) => {
		const next = selected === n.id ? null : n.id;
		setSelected(next);
		if (next && n.scenarioId) onOpenAttack(n.scenarioId);
	};
	if (!graph.columns.attack.length) return null;

	return (
		<section className="mb-4 flex flex-col gap-2" aria-labelledby="rt-graph-title">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 id="rt-graph-title" className="text-sm font-semibold text-text-primary">
					{m.RT_GRAPH_TITLE}
				</h3>
				<div className="flex flex-wrap items-center gap-2">
					{selected ? (
						<Button size="xs" color="secondary" onPress={() => setSelected(null)}>
							{m.RT_GRAPH_CLEAR}
						</Button>
					) : null}
					<ZoomControls zoom={z.zoom} onIn={z.zoomIn} onOut={z.zoomOut} onFit={z.fit} onReset={z.reset} />
				</div>
			</div>
			<p className="text-xs text-tertiary">{m.RT_GRAPH_HELP}</p>
			<ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-tertiary">
				{(["danger", "warning", "good", "neutral"] as const).map((t) => (
					<li key={t} className="flex items-center gap-1.5">
						<span className="inline-block size-2.5 rounded-sm" style={{ background: TONE_COLOR[t] }} aria-hidden />
						{m.RT_GRAPH_LEGEND_TONES[t]}
					</li>
				))}
				<li className="flex items-center gap-1.5">
					<svg width="22" height="6" aria-hidden>
						<line x1={0} y1={3} x2={22} y2={3} stroke={THROUGH} strokeWidth={2.5} />
					</svg>
					{m.RT_GRAPH_LEGEND_THROUGH}
				</li>
				<li className="flex items-center gap-1.5">
					<svg width="22" height="6" aria-hidden>
						<line x1={0} y1={3} x2={22} y2={3} stroke={OTHER} strokeWidth={1.5} strokeDasharray="4 3" />
					</svg>
					{m.RT_GRAPH_LEGEND_OTHER}
				</li>
			</ul>
			<div
				tabIndex={0}
				aria-label={m.RT_GRAPH_ZOOM_HINT}
				title={m.RT_GRAPH_ZOOM_HINT}
				data-testid="rt-graph-frame"
				className="relative h-[clamp(280px,56vh,640px)] cursor-grab touch-none overflow-auto rounded-lg border border-stone-200 bg-stone-50 bg-[radial-gradient(circle,rgba(120,113,108,0.18)_1px,transparent_1px)] bg-size-[18px_18px] outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 active:cursor-grabbing dark:border-stone-800 dark:bg-stone-950 dark:bg-[radial-gradient(circle,rgba(168,162,158,0.12)_1px,transparent_1px)]"
				{...z.frameProps}
			>
				<svg
					role="group"
					aria-label={m.RT_GRAPH_TITLE}
					width={Math.round(WIDTH * z.zoom)}
					height={Math.round(height * z.zoom)}
					viewBox={`0 0 ${WIDTH} ${height}`}
					className="block"
					onClick={() => {
						if (!z.wasDrag()) setSelected(null);
					}}
				>
					{COLUMNS.map((c, ci) => (
						<text key={c} x={ci * COL_W + COL_W / 2} y={26} textAnchor="middle" fontSize={13} fontWeight={600} fill={COLUMN_COLOR[c]}>
							{m.RT_GRAPH_COLUMNS[c]}
						</text>
					))}
					{/* Other routes first, so the attack paths draw on top. */}
					{[...graph.edges]
						.sort((a, b) => Number(a.attackPath) - Number(b.attackPath))
						.map((e) => {
							const a = at.get(e.from);
							const b = at.get(e.to);
							if (!a || !b) return null;
							const x1 = a.x + R;
							const x2 = b.x - R;
							const mid = (x1 + x2) / 2;
							const on = !lit || edgeLit(lit, e);
							return (
								<path
									key={`${e.from}>${e.to}`}
									d={`M ${x1} ${a.y} C ${mid} ${a.y}, ${mid} ${b.y}, ${x2} ${b.y}`}
									fill="none"
									stroke={e.attackPath ? THROUGH : OTHER}
									strokeWidth={e.attackPath ? 2.5 : 1.5}
									strokeDasharray={e.attackPath ? undefined : "4 3"}
									opacity={on ? 1 : 0.12}
								/>
							);
						})}
					{COLUMNS.flatMap((c) =>
						graph.columns[c].map((n) => {
							const p = at.get(n.id)!;
							const label = nodeLabel(n);
							const on = selected === n.id;
							return (
								<g
									key={n.id}
									transform={`translate(${p.x}, ${p.y})`}
									opacity={!lit || lit.has(n.id) ? 1 : 0.25}
									role="button"
									tabIndex={0}
									aria-pressed={on}
									aria-label={m.RT_GRAPH_NODE(label, n.steps, n.onAttackPath)}
									className="cursor-pointer outline-hidden"
									onClick={(ev) => {
										ev.stopPropagation();
										if (!z.wasDrag()) choose(n);
									}}
									onKeyDown={(ev) => {
										if (ev.key === "Enter" || ev.key === " ") {
											ev.preventDefault();
											choose(n);
										}
									}}
								>
									<title>{`${label} · ${m.RT_GRAPH_STEPS(n.steps)}`}</title>
									<circle r={R} fill={COLUMN_COLOR[c]} fillOpacity={0.1} stroke={COLUMN_COLOR[c]} strokeOpacity={on ? 1 : 0.45} strokeWidth={on ? 2.5 : 1.5} />
									<g style={{ color: COLUMN_COLOR[c] }}>
										<Icon column={c} />
									</g>
									<circle cx={R * 0.72} cy={-R * 0.72} r={4.5} fill={TONE_COLOR[n.tone]} stroke="white" strokeWidth={1.5} />
									<text y={R + 18} textAnchor="middle" fontSize={13} className={c === "path" ? "fill-stone-800 font-mono dark:fill-stone-200" : "fill-stone-800 dark:fill-stone-200"}>
										{clip(label)}
									</text>
									<text y={R + 34} textAnchor="middle" fontSize={11} className="fill-stone-500 dark:fill-stone-400">
										{m.RT_GRAPH_STEPS(n.steps)}
									</text>
								</g>
							);
						}),
					)}
				</svg>
			</div>
		</section>
	);
}
