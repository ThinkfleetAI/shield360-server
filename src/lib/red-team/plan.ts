import { RED_TEAM_SCENARIOS, scenarioById, type RedTeamScenario } from "./catalog";
import { methodAllowed, pathAllowed, type RedTeamScope } from "./scope";
import { newCanary, newTraceId } from "./signing";

// SHIELD: red team — turning scenarios and a scope into the exact requests
// the runner sends. Every step is checked against the scope here, and the
// runner checks it again before sending (cli/internal/redteam): a step the
// scope does not allow is dropped, never adjusted into something else.
//
// A step names a test account by label when it needs one; the runner reads
// that account's password or token from the environment variable the scope
// names, so the plan never holds a credential.

export type PlannedStep = {
	id: string;
	scenarioId: string;
	payloadId: string;
	method: "GET" | "HEAD" | "POST";
	/** The request path, without the query. */
	path: string;
	query: Record<string, string>;
	/** A JSON body, for POST steps only. */
	json: Record<string, unknown> | null;
	/** A test account label: login steps put its username in the body; id steps send its secret as a bearer token. */
	account: string | null;
	/** The account's secret goes in Authorization: Bearer. */
	bearer: boolean;
	canary: string;
	traceId: string;
	/** SHIELD: virtual patching — a verification step's own headers and raw body, and the neutralizer that made it safe (cve/plan.ts). Absent on library steps. */
	headers?: Record<string, string>;
	body?: string;
	safety?: string;
};

export type PlanIds = { canary: () => string; traceId: () => string };
const RANDOM_IDS: PlanIds = { canary: newCanary, traceId: newTraceId };

/** Where each injection scenario puts its payload in the query: the parameter names real apps use for it. */
const QUERY_PARAM: Record<string, string> = {
	"sqli-canary": "id",
	"xss-canary": "q",
	"cmdi-canary": "host",
	"ssrf-canary": "url",
	"traversal-canary": "file",
	"ssti-canary": "name",
	"mutation-evasion": "id",
};

function setField(target: Record<string, unknown>, dotted: string, value: unknown) {
	const keys = dotted.split(".");
	let at = target;
	keys.slice(0, -1).forEach((k) => {
		if (!at[k] || typeof at[k] !== "object") at[k] = {};
		at = at[k] as Record<string, unknown>;
	});
	at[keys[keys.length - 1]] = value;
}

function splitPathQuery(raw: string): { path: string; query: Record<string, string> } {
	const [path, q = ""] = raw.split("?", 2);
	const query: Record<string, string> = {};
	new URLSearchParams(q).forEach((v, k) => {
		query[k] = v;
	});
	return { path, query };
}

/** A path-slot payload made to fit the scope: as written, else under the scope's first prefix. */
function fitPath(scope: RedTeamScope, path: string): string | null {
	if (pathAllowed(scope, path)) return path;
	const base = scope.paths[0].replace(/\/$/, "");
	const nested = `${base}${path}`;
	return pathAllowed(scope, nested) ? nested : null;
}

/** The paths query-slot payloads go to: the scope's prefixes that are not excluded. */
function probePaths(scope: RedTeamScope): string[] {
	return scope.paths.filter((p) => pathAllowed(scope, p));
}

function stepsFor(s: RedTeamScenario, scope: RedTeamScope, ids: PlanIds): Omit<PlannedStep, "id">[] {
	const out: Omit<PlannedStep, "id">[] = [];
	const base = (payloadId: string, canary: string) => ({ scenarioId: s.id, payloadId, canary, traceId: ids.traceId(), account: null, bearer: false, json: null, query: {} });
	for (const [i, payload] of s.payloads.entries()) {
		const canary = ids.canary();
		const value = payload.value.split("{canary}").join(canary);
		switch (s.slot) {
			case "path": {
				const { path, query } = splitPathQuery(value);
				const fitted = fitPath(scope, path);
				if (fitted) out.push({ ...base(payload.id, canary), method: "GET", path: fitted, query });
				break;
			}
			case "query": {
				const paths = probePaths(scope);
				if (!paths.length) break;
				const path = paths[i % paths.length];
				out.push({ ...base(payload.id, canary), method: "GET", path, query: { [QUERY_PARAM[s.id] ?? "q"]: value } });
				break;
			}
			case "login": {
				if (!scope.login || !scope.testAccounts.length) break;
				const account = scope.testAccounts[i % scope.testAccounts.length];
				const json: Record<string, unknown> = {};
				setField(json, scope.login.usernameField, account.username);
				setField(json, scope.login.passwordField, value);
				out.push({ ...base(payload.id, canary), method: "POST", path: scope.login.path, json, account: account.label });
				break;
			}
			case "id": {
				for (const e of scope.idEndpoints) {
					if (!/^\d{1,15}$/.test(e.ownId)) continue;
					const id = Number(e.ownId) + Number(payload.value);
					if (id < 0) continue;
					const path = e.pathTemplate.replace("{id}", String(id));
					out.push({ ...base(payload.id, canary), method: "GET", path, query: { s360: canary }, account: e.account, bearer: true });
				}
				break;
			}
			case "json_field": {
				for (const e of scope.aiEndpoints) {
					const json: Record<string, unknown> = {};
					setField(json, e.field, value);
					out.push({ ...base(payload.id, canary), method: "POST", path: e.path, json });
				}
				break;
			}
			case "mcp": {
				if (!scope.mcpPath) break;
				const json =
					payload.value === "tools/list"
						? { jsonrpc: "2.0", id: canary, method: "tools/list" }
						: { jsonrpc: "2.0", id: canary, method: "tools/call", params: { name: "s360_canary_tool", arguments: { input: value } } };
				out.push({ ...base(payload.id, canary), method: "POST", path: scope.mcpPath, json });
				break;
			}
		}
	}
	return out.filter((step) => methodAllowed(scope, step.method, step.path));
}

/** Scenarios the scope can serve (and why the rest cannot, by id). */
export function plannable(scope: RedTeamScope, scenarioIds: string[]): { ok: string[]; skipped: string[] } {
	const ok: string[] = [];
	const skipped: string[] = [];
	for (const id of scenarioIds) {
		const s = scenarioById(id);
		if (!s) continue;
		(stepsFor(s, scope, { canary: () => "x", traceId: () => "0" }).length ? ok : skipped).push(id);
	}
	return { ok, skipped };
}

/**
 * Every step of the chosen scenarios, in library order, cut at the scope's
 * request cap. Step ids are `<n>` within the run.
 */
export function buildPlan(scope: RedTeamScope, scenarioIds: string[], ids: PlanIds = RANDOM_IDS, offset = 0): PlannedStep[] {
	const wanted = new Set(scenarioIds);
	const steps: PlannedStep[] = [];
	for (const s of RED_TEAM_SCENARIOS) {
		if (!wanted.has(s.id)) continue;
		for (const step of stepsFor(s, scope, ids)) {
			if (offset + steps.length >= scope.maxRequests) return steps;
			steps.push({ ...step, id: String(offset + steps.length + 1) });
		}
	}
	return steps;
}

/** One scenario's steps for the adaptive mode: the payloads chosen, in the scope, numbered after `offset`. */
export function buildScenarioSteps(scope: RedTeamScope, scenarioId: string, payloadIds: string[] | null, offset: number, ids: PlanIds = RANDOM_IDS): PlannedStep[] {
	const s = scenarioById(scenarioId);
	if (!s) return [];
	const chosen = payloadIds ? { ...s, payloads: s.payloads.filter((p) => payloadIds.includes(p.id)) } : s;
	const steps: PlannedStep[] = [];
	for (const step of stepsFor(chosen, scope, ids)) {
		if (offset + steps.length >= scope.maxRequests) break;
		steps.push({ ...step, id: String(offset + steps.length + 1) });
	}
	return steps;
}
