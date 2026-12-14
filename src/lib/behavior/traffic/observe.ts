import { HOUR_MS, MODEL_LIMITS, type Facet, type SubjectKind, type SubjectSource } from "@/lib/behavior/traffic/shared";
import type { Observation } from "@/lib/behavior/traffic/model";

// SHIELD: behavior learning — the reads' rows as observations per subject.
// Pure. Values are cut to a bounded length and empty ones named "(none)" by
// the model; a full client address never appears (the reads return networks).

type Row = Record<string, unknown>;

export type SubjectObservation = { kind: SubjectKind; key: string; source: SubjectSource; app: string; observation: Observation };

const num = (v: unknown) => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown, max = 160) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v)).slice(0, max);
const strings = (v: unknown, max = 160) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean) : []);

/** Subject ids: unique per environment and stable across runs. */
export const subjectId = (kind: SubjectKind, key: string) => `${kind}\u0000${key}`;
export const edgeAppKey = (app: string) => `edge|${app || "(none)"}`;
export const edgeRouteKey = (app: string, route: string) => `edge|${app || "(none)"}|${route}`;
export const rollupAppKey = (app: string) => `app|${app}`;
export const rollupRouteKey = (app: string, route: string) => `app|${app}|${route}`;
/** "app route" as the sequence read joins them. */
export const step = (app: string, route: string) => `${app} ${route}`;

class Builder {
	readonly out = new Map<string, SubjectObservation>();
	constructor(
		readonly start: number,
		readonly minutes: number
	) {}
	get(kind: SubjectKind, key: string, source: SubjectSource, app: string): SubjectObservation {
		const k = subjectId(kind, key.slice(0, MODEL_LIMITS.keyLength));
		let s = this.out.get(k);
		if (!s) {
			s = { kind, key: key.slice(0, MODEL_LIMITS.keyLength), source, app, observation: { start: this.start, minutes: this.minutes, count: 0, facets: {} } };
			this.out.set(k, s);
		}
		return s;
	}
	add(s: SubjectObservation, count: number, facets: Partial<Record<Facet, string>>) {
		s.observation.count += count;
		for (const [facet, value] of Object.entries(facets) as [Facet, string][]) {
			const f = (s.observation.facets![facet] ??= {});
			f[value] = (f[value] ?? 0) + count;
		}
	}
	seq(s: SubjectObservation, path: string[]) {
		if (path.length > 1) (s.observation.sequences ??= []).push(path);
	}
}

/** Edge's grouped rows and client paths: route, app, client and client-type subjects. */
export function edgeObservations(rows: Row[], paths: Row[], start: number, minutes: number): SubjectObservation[] {
	const b = new Builder(start, minutes);
	const topApp = new Map<string, { app: string; n: number }>();
	for (const r of rows) {
		const count = num(r.requests);
		if (count <= 0) continue;
		const app = str(r.app, 128);
		const route = str(r.route) || "/";
		const network = str(r.network, 64);
		const clientType = str(r.client_type, 32) || "unknown";
		const country = str(r.country, 8);
		const asn = str(r.asn, 16);
		const method = str(r.method, 10);
		const status = str(r.status, 4);
		b.add(b.get("route", edgeRouteKey(app, route), "edge", app), count, { network, country, asn, client_type: clientType, method, status });
		b.add(b.get("app", edgeAppKey(app), "edge", app), count, { route, status, client_type: clientType, country });
		b.add(b.get("client_type", clientType, "edge", ""), count, { route: step(app, route), status, country });
		if (network) {
			b.add(b.get("client", network, "edge", app), count, { route: step(app, route), country, asn, client_type: clientType, status, method });
			const t = topApp.get(network);
			if (!t || count > t.n) topApp.set(network, { app, n: count });
		}
	}
	for (const r of paths) {
		const network = str(r.network, 64);
		const path = strings(r.path);
		if (!network || path.length < 2) continue;
		const clientType = str(r.client_type, 32) || "unknown";
		if (b.out.has(subjectId("client", network))) b.seq(b.get("client", network, "edge", topApp.get(network)?.app ?? ""), path);
		if (b.out.has(subjectId("client_type", clientType))) b.seq(b.get("client_type", clientType, "edge", ""), path);
		// Within one app, the app's own model learns route after route.
		const byApp = new Map<string, string[]>();
		for (const s of path) {
			const i = s.indexOf(" ");
			const app = i > 0 ? s.slice(0, i) : "";
			const route = i > 0 ? s.slice(i + 1) : s;
			(byApp.get(app) ?? byApp.set(app, []).get(app)!).push(route);
		}
		for (const [app, routes] of byApp) if (b.out.has(subjectId("app", edgeAppKey(app)))) b.seq(b.get("app", edgeAppKey(app), "edge", app), routes);
	}
	// A client's app is the one it sent most to.
	for (const s of b.out.values()) if (s.kind === "client") s.app = topApp.get(s.key)?.app ?? s.app;
	return Array.from(b.out.values());
}

/** Agent runs: one agent subject per agent name, counted in runs (traces). */
export function agentObservations(rows: Row[], start: number, minutes: number): SubjectObservation[] {
	const b = new Builder(start, minutes);
	for (const r of rows) {
		const agent = str(r.agent, 128);
		if (!agent) continue;
		const tools = strings(r.tools, 128);
		const s = b.get("agent", agent, "agents", agent);
		b.add(s, 1, { status: num(r.errors) > 0 ? "error" : "ok", ...(str(r.model, 128) ? { model: str(r.model, 128) } : {}) });
		const toolCounts = s.observation.facets!.tool ?? (s.observation.facets!.tool = {});
		for (const t of tools) toolCounts[t] = (toolCounts[t] ?? 0) + 1;
		b.seq(s, tools);
	}
	return Array.from(b.out.values());
}

/** Rollup rows of one hour: app and route subjects the apps report. */
export function rollupObservations(rows: Row[], hour: number): SubjectObservation[] {
	const b = new Builder(hour, 60);
	for (const r of rows) {
		const requests = num(r.requests);
		if (requests <= 0) continue;
		const errors = Math.min(requests, num(r.errors));
		const app = str(r.app, 128);
		const route = str(r.route);
		const status = { ok: requests - errors, error: errors };
		for (const s of [b.get("app", rollupAppKey(app), "rollup", app), b.get("route", rollupRouteKey(app, route), "rollup", app)]) {
			s.observation.count += requests;
			const f = (s.observation.facets!.status ??= {});
			f.ok = (f.ok ?? 0) + status.ok;
			f.error = (f.error ?? 0) + status.error;
			if (s.kind === "app") {
				const routes = (s.observation.facets!.route ??= {});
				routes[route] = (routes[route] ?? 0) + requests;
			}
		}
	}
	return Array.from(b.out.values());
}

/** Rollup rows grouped by hour, oldest first. */
export function rollupHours(rows: Row[]): { hour: number; rows: Row[] }[] {
	const byHour = new Map<number, Row[]>();
	for (const r of rows) {
		const hour = num(r.hour) * 1000;
		if (!hour || hour % HOUR_MS) continue;
		(byHour.get(hour) ?? byHour.set(hour, []).get(hour)!).push(r);
	}
	return Array.from(byHour.entries())
		.sort((a, b) => a[0] - b[0])
		.map(([hour, rows]) => ({ hour, rows }));
}
