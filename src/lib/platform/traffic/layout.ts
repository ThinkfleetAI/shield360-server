/**
 * Where the traffic map puts things.
 *
 * Two deterministic radial layouts, so a map that refreshes every few seconds
 * does not reshuffle under the viewer's eyes:
 *
 *  - `hubLayout`   one agent in the middle, its targets on a circle around it,
 *                  each kind in its own arc (models together, tools together…).
 *  - `ringsLayout` many agents on an inner ring, grouped by project, and every
 *                  target they reached on an outer ring, grouped by kind.
 *
 * Order within an arc is by name, never by traffic, so a node keeps its place
 * while its numbers change. Positions are in abstract units; the canvas fits
 * them to the screen.
 */

import { TRAFFIC_TARGET_KINDS, type TrafficTargetKind } from "./targets";

export interface Point {
	x: number;
	y: number;
	/** Angle from the centre, radians; labels use it to sit outside the ring. */
	angle: number;
}

export interface LayoutTarget {
	id: string;
	kind: TrafficTargetKind;
	/** Sort key within its kind; "other" nodes should sort last. */
	sortKey: string;
}

export interface LayoutAgent {
	id: string;
	/** Agents of one group sit next to each other on the inner ring. */
	group: string;
	sortKey: string;
}

const TAU = Math.PI * 2;
/** Arc length each node needs so neighbours' labels do not collide. */
const NODE_SPACING = 46;
const MIN_TARGET_RADIUS = 220;
const MIN_AGENT_RADIUS = 120;
const RING_GAP = 200;

function polar(radius: number, angle: number): Point {
	return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, angle };
}

function byKindThenName(a: LayoutTarget, b: LayoutTarget) {
	return (
		TRAFFIC_TARGET_KINDS.indexOf(a.kind) - TRAFFIC_TARGET_KINDS.indexOf(b.kind) ||
		a.sortKey.localeCompare(b.sortKey) ||
		a.id.localeCompare(b.id)
	);
}

/**
 * Places `items` evenly on a circle, leaving an empty slot between groups so
 * each group reads as its own arc. Starts at twelve o'clock.
 */
function placeOnRing<T>(
	items: T[],
	groupOf: (item: T) => string,
	idOf: (item: T) => string,
	minRadius: number
): { positions: Map<string, Point>; radius: number } {
	const positions = new Map<string, Point>();
	if (!items.length) return { positions, radius: minRadius };
	const groups = new Set(items.map(groupOf)).size;
	const slots = items.length + (groups > 1 ? groups : 0);
	const radius = Math.max(minRadius, (slots * NODE_SPACING) / TAU);
	const step = TAU / slots;
	let slot = 0;
	let previousGroup: string | null = null;
	for (const item of items) {
		const group = groupOf(item);
		if (groups > 1 && previousGroup !== null && group !== previousGroup) slot += 1;
		previousGroup = group;
		positions.set(idOf(item), polar(radius, -Math.PI / 2 + slot * step));
		slot += 1;
	}
	return { positions, radius };
}

export function hubLayout(hubId: string, targets: LayoutTarget[]): Map<string, Point> {
	const sorted = [...targets].sort(byKindThenName);
	const { positions } = placeOnRing(sorted, (t) => t.kind, (t) => t.id, MIN_TARGET_RADIUS);
	positions.set(hubId, { x: 0, y: 0, angle: -Math.PI / 2 });
	return positions;
}

export function ringsLayout(agents: LayoutAgent[], targets: LayoutTarget[]): Map<string, Point> {
	const sortedAgents = [...agents].sort(
		(a, b) => a.group.localeCompare(b.group) || a.sortKey.localeCompare(b.sortKey) || a.id.localeCompare(b.id)
	);
	const positions = new Map<string, Point>();
	let agentRadius = 0;
	if (sortedAgents.length === 1) {
		positions.set(sortedAgents[0].id, { x: 0, y: 0, angle: -Math.PI / 2 });
	} else if (sortedAgents.length > 1) {
		const inner = placeOnRing(sortedAgents, (a) => a.group, (a) => a.id, MIN_AGENT_RADIUS);
		inner.positions.forEach((p, id) => positions.set(id, p));
		agentRadius = inner.radius;
	}
	const sortedTargets = [...targets].sort(byKindThenName);
	const outer = placeOnRing(sortedTargets, (t) => t.kind, (t) => t.id, Math.max(MIN_TARGET_RADIUS, agentRadius + RING_GAP));
	outer.positions.forEach((p, id) => positions.set(id, p));
	return positions;
}

/** Bounds of a layout, padded for node labels. */
export function layoutBounds(positions: Map<string, Point>, pad = 140) {
	let minX = -pad;
	let minY = -pad;
	let maxX = pad;
	let maxY = pad;
	positions.forEach((p) => {
		minX = Math.min(minX, p.x - pad);
		minY = Math.min(minY, p.y - pad);
		maxX = Math.max(maxX, p.x + pad);
		maxY = Math.max(maxY, p.y + pad);
	});
	return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * A curve from one node to another that bows toward the centre, so the many
 * edges of a ring bundle through the middle instead of criss-crossing.
 */
export function edgePath(from: Point, to: Point, bend = 0.25): string {
	const mx = (from.x + to.x) / 2;
	const my = (from.y + to.y) / 2;
	const cx = mx * (1 - bend);
	const cy = my * (1 - bend);
	return `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;
}

/** Stroke width for an edge carrying `calls`, relative to the busiest edge. */
export function edgeWidth(calls: number, maxCalls: number): number {
	if (maxCalls <= 0 || calls <= 0) return 1;
	return 1 + 5 * (Math.log1p(calls) / Math.log1p(maxCalls));
}

/** Radius for a node carrying `calls`, relative to the busiest node. */
export function nodeRadius(calls: number, maxCalls: number): number {
	if (maxCalls <= 0 || calls <= 0) return 12;
	return 12 + 10 * Math.sqrt(calls / maxCalls);
}

export interface LayoutBranch {
	id: string;
	parentId: string;
	level: 1 | 2;
	sortKey: string;
}

/** How far out each fan-out level sits beyond its parent, in layout units. */
const FANOUT_STEP = 170;
/** Arc length between neighbouring leaves, so their labels do not collide. */
const LEAF_SPACING = 84;

/**
 * Fan a target out as a small tree pointing away from the centre: its leaves
 * share one evenly spaced arc two steps out, and each branch sits one step out,
 * centred over its own leaves (or in a slot of its own when it has none).
 * Sorted by name so a branch keeps its place while its numbers change.
 */
export function fanoutLayout(base: Map<string, Point>, branches: LayoutBranch[]): Map<string, Point> {
	const positions = new Map(base);
	const byParent = new Map<string, LayoutBranch[]>();
	for (const b of branches) byParent.set(b.parentId, [...(byParent.get(b.parentId) ?? []), b]);
	const order = (list: LayoutBranch[]) =>
		[...list].sort((a, b) => a.sortKey.localeCompare(b.sortKey) || a.id.localeCompare(b.id));

	for (const b of branches) {
		if (b.level !== 1) continue;
		const target = positions.get(b.parentId);
		if (!target || positions.has(b.id)) continue;
		const level1 = order((byParent.get(b.parentId) ?? []).filter((x) => x.level === 1));
		const distance = Math.hypot(target.x, target.y);
		const angle = distance < 1 ? target.angle : Math.atan2(target.y, target.x);
		const r1 = distance + FANOUT_STEP;
		const r2 = distance + FANOUT_STEP * 2;
		// One slot per leaf, or per branch without leaves, laid out in order.
		const slots: Array<{ branch: LayoutBranch; leaf?: LayoutBranch }> = [];
		for (const branch of level1) {
			const leaves = order((byParent.get(branch.id) ?? []).filter((x) => x.level === 2));
			if (!leaves.length) slots.push({ branch });
			for (const leaf of leaves) slots.push({ branch, leaf });
		}
		const step = LEAF_SPACING / r2;
		const start = angle - (step * (slots.length - 1)) / 2;
		const slotAngles = new Map<string, number[]>();
		slots.forEach((slot, i) => {
			const a = start + step * i;
			if (slot.leaf) positions.set(slot.leaf.id, { x: Math.cos(a) * r2, y: Math.sin(a) * r2, angle: a });
			slotAngles.set(slot.branch.id, [...(slotAngles.get(slot.branch.id) ?? []), a]);
		});
		for (const branch of level1) {
			const angles = slotAngles.get(branch.id) ?? [angle];
			const a = angles.reduce((sum, x) => sum + x, 0) / angles.length;
			positions.set(branch.id, { x: Math.cos(a) * r1, y: Math.sin(a) * r1, angle: a });
		}
	}
	return positions;
}
