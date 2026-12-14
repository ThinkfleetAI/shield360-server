"use client";

/**
 * SHIELD: AI attack story — the compact path graph: client → Edge → each
 * service → the data stores, agents and tools under it. Inline SVG with the
 * theme's tokens, so it reads in light and dark mode.
 */

import getMessage from "@/constants/messages";
import { layoutPath, PATH_GEOMETRY } from "@/lib/platform/analyst/case-investigation/attack-story/layout";
import type { AttackStory, PathNodeKind } from "@/lib/platform/analyst/case-investigation/attack-story/types";

const NODE_TONE: Record<PathNodeKind, string> = {
	client: "fill-bg-error-primary stroke-border-error",
	edge: "fill-bg-secondary stroke-border-primary",
	service: "fill-bg-brand-primary stroke-border-brand",
	data: "fill-bg-warning-primary stroke-border-primary",
	agent: "fill-bg-secondary stroke-border-primary",
	tool: "fill-bg-secondary stroke-border-primary",
	// SHIELD: investigation — a host the host agent watches.
	host: "fill-bg-warning-primary stroke-border-primary",
};

export default function PathGraph({ path }: { path: AttackStory["path"] }) {
	const m = getMessage();
	if (!path.nodes.length) return <p className="text-sm text-tertiary">{m.ATTACK_STORY_PATH_EMPTY}</p>;
	const g = PATH_GEOMETRY;
	const placed = layoutPath(path.nodes, path.edges);
	return (
		<div className="overflow-x-auto" data-testid="attack-story-path">
			<svg role="img" aria-label={m.ATTACK_STORY_PATH_TITLE} width={placed.width} height={placed.height} viewBox={`0 0 ${placed.width} ${placed.height}`} className="max-w-none">
				{placed.edges.map((e) => {
					const mid = (e.x1 + e.x2) / 2;
					return (
						<g key={`${e.from}>${e.to}`}>
							<path d={`M${e.x1},${e.y1} C${mid},${e.y1} ${mid},${e.y2} ${e.x2},${e.y2}`} className="fill-none stroke-border-primary" strokeWidth={Math.min(1 + Math.log2(e.count + 1), 5)} />
							<text x={mid} y={(e.y1 + e.y2) / 2 - 4} textAnchor="middle" className="fill-text-tertiary text-xs tabular-nums">
								{e.count.toLocaleString()}
							</text>
						</g>
					);
				})}
				{placed.nodes.map((n) => (
					<g key={n.id}>
						<rect x={n.x} y={n.y} width={g.nodeWidth} height={g.nodeHeight} rx={8} className={NODE_TONE[n.kind]} strokeWidth={1} />
						<text x={n.x + g.nodeWidth / 2} y={n.y + g.nodeHeight / 2 + 4} textAnchor="middle" className="fill-text-primary text-xs font-medium">
							<title>{n.label}</title>
							{n.label.length > 20 ? `${n.label.slice(0, 19)}…` : n.label}
						</text>
					</g>
				))}
			</svg>
		</div>
	);
}
