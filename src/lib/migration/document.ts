import getMessage from "@/constants/messages";
import { planDatadogDashboard } from "@/lib/migration/datadog-dashboard";
import { planMonitor, planSlo } from "@/lib/migration/datadog-monitor";
import { planGrafanaDashboard } from "@/lib/migration/grafana";
import { MIGRATION_LIMITS, MIGRATION_MAX_BYTES, countStatuses, emptyDetected, type MigrationPlan } from "@/lib/migration/types";

// SHIELD: migration — reading an uploaded export, safely, into a plan.
//
// The text is at most MIGRATION_MAX_BYTES (5 MB), parsed with JSON.parse
// (never evaluated), at most MIGRATION_LIMITS.depth deep, and every value read
// from it is type-checked where it is used (the planners treat the document
// as untrusted input). Accepted shapes, alone or in an array:
//
//   Datadog dashboard      { title, widgets: [...], layout_type, template_variables }
//   Datadog monitor        { name, type, query, options }
//   Datadog SLO            { name, type: metric | monitor | time_slice, thresholds }
//   Datadog list answers   { dashboards: [...] } { monitors: [...] } { slos: [...] } / { data: [...] }
//   Grafana dashboard      { panels | rows, templating, schemaVersion } or { dashboard: {...} }
//
// Anything else in the file is listed in `skipped` with the reason. Pure.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

export class MigrationInputError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

function depthOf(value: unknown, limit: number): boolean {
	// Iterative, so a deep document cannot overflow the stack.
	const stack: [unknown, number][] = [[value, 0]];
	let visited = 0;
	while (stack.length) {
		const [v, d] = stack.pop() as [unknown, number];
		if (d > limit) return false;
		if (++visited > 2_000_000) return false;
		if (Array.isArray(v)) for (const x of v) stack.push([x, d + 1]);
		else if (v && typeof v === "object") for (const x of Object.values(v as Obj)) stack.push([x, d + 1]);
	}
	return true;
}

/** The uploaded text as JSON, or a MigrationInputError (400/413). */
export function parseExport(text: unknown): unknown {
	const m = getMessage();
	if (typeof text !== "string" || !text.trim()) throw new MigrationInputError(m.MIG_INPUT_EMPTY);
	if (Buffer.byteLength(text, "utf8") > MIGRATION_MAX_BYTES) throw new MigrationInputError(m.MIG_INPUT_TOO_LARGE(MIGRATION_MAX_BYTES / 1024 / 1024), 413);
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new MigrationInputError(m.MIG_INPUT_NOT_JSON);
	}
	if (!parsed || typeof parsed !== "object") throw new MigrationInputError(m.MIG_INPUT_SHAPE);
	if (!depthOf(parsed, MIGRATION_LIMITS.depth)) throw new MigrationInputError(m.MIG_INPUT_TOO_DEEP(MIGRATION_LIMITS.depth));
	return parsed;
}

export type Classified = { dashboards: { kind: "datadog" | "grafana"; raw: Obj }[]; monitors: Obj[]; slos: Obj[]; skipped: { what: string; reason: string }[] };

const isDatadogDashboard = (o: Obj) => Array.isArray(o.widgets);
const isGrafanaDashboard = (o: Obj) => (isObj(o.dashboard) && (Array.isArray(o.dashboard.panels) || Array.isArray(o.dashboard.rows))) || ((Array.isArray(o.panels) || Array.isArray(o.rows)) && ("schemaVersion" in o || "templating" in o || "uid" in o || Array.isArray(o.panels)));
const isMonitor = (o: Obj) => typeof o.query === "string" && typeof o.type === "string" && !Array.isArray(o.thresholds);
const isSlo = (o: Obj) => Array.isArray(o.thresholds) && (o.type === "metric" || o.type === "monitor" || o.type === "time_slice");

/** Sorts a parsed export into dashboards, monitors and SLOs. */
export function classify(doc: unknown): Classified {
	const m = getMessage();
	const out: Classified = { dashboards: [], monitors: [], slos: [], skipped: [] };
	const visit = (v: unknown, depth: number) => {
		if (depth > 3) return;
		if (Array.isArray(v)) {
			for (const x of v) visit(x, depth + 1);
			return;
		}
		if (!isObj(v)) return;
		if (isDatadogDashboard(v)) out.dashboards.push({ kind: "datadog", raw: v });
		else if (isGrafanaDashboard(v)) out.dashboards.push({ kind: "grafana", raw: v });
		else if (isSlo(v)) out.slos.push(v);
		else if (isMonitor(v)) out.monitors.push(v);
		else if (Array.isArray(v.dashboards) || Array.isArray(v.monitors) || Array.isArray(v.slos) || Array.isArray(v.data)) {
			for (const key of ["dashboards", "monitors", "slos", "data"]) if (Array.isArray(v[key])) visit(v[key], depth + 1);
		} else {
			const name = typeof v.title === "string" ? v.title : typeof v.name === "string" ? v.name : m.MIG_UNKNOWN_ITEM;
			out.skipped.push({ what: name.slice(0, 120), reason: m.MIG_REASON_UNKNOWN_SHAPE });
		}
	};
	visit(doc, 0);
	if (out.dashboards.length > MIGRATION_LIMITS.dashboards) {
		for (const d of out.dashboards.slice(MIGRATION_LIMITS.dashboards)) out.skipped.push({ what: String(d.raw.title ?? (isObj(d.raw.dashboard) ? d.raw.dashboard.title : "") ?? "").slice(0, 120), reason: m.MIG_REASON_TOO_MANY(MIGRATION_LIMITS.dashboards) });
		out.dashboards = out.dashboards.slice(0, MIGRATION_LIMITS.dashboards);
	}
	if (out.monitors.length > MIGRATION_LIMITS.monitors) {
		out.skipped.push({ what: m.MIG_MONITORS, reason: m.MIG_REASON_TOO_MANY(MIGRATION_LIMITS.monitors) });
		out.monitors = out.monitors.slice(0, MIGRATION_LIMITS.monitors);
	}
	if (out.slos.length > MIGRATION_LIMITS.slos) {
		out.skipped.push({ what: m.MIG_SLOS, reason: m.MIG_REASON_TOO_MANY(MIGRATION_LIMITS.slos) });
		out.slos = out.slos.slice(0, MIGRATION_LIMITS.slos);
	}
	return out;
}

/** An export's plan: every dashboard, monitor and SLO, translated, each with its status. */
export function planExport(doc: unknown): MigrationPlan {
	const m = getMessage();
	const c = classify(doc);
	if (!c.dashboards.length && !c.monitors.length && !c.slos.length) throw new MigrationInputError(m.MIG_INPUT_NOTHING);
	const detected = emptyDetected();
	const dashboards = c.dashboards.map((d, i) => (d.kind === "grafana" ? planGrafanaDashboard(d.raw, i, detected) : planDatadogDashboard(d.raw, i, detected)));
	const monitors = c.monitors.map((raw, i) => planMonitor(raw, i, detected));
	const slos = c.slos.map((raw, i) => planSlo(raw, i));
	if (slos.some((s) => s.slo)) detected.apm = true;
	const source = c.dashboards.length && c.dashboards.every((d) => d.kind === "grafana") && !c.monitors.length && !c.slos.length ? "grafana" : "datadog";
	const plan = { source, dashboards, monitors, slos, skipped: c.skipped, detected } as Omit<MigrationPlan, "counts">;
	return { ...plan, counts: countStatuses(plan) };
}

/** The raw monitors of an export, in plan order (an AI translation is applied to the one it names). */
export const rawMonitors = (doc: unknown): Obj[] => classify(doc).monitors;
