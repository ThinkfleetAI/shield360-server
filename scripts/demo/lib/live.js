// The demo's live trickle: a few minutes of Northwind's activity at a time.
//
// Pure, like the rest of the seeder: given the world, the slice of time
// (from, to] and what the demo already holds for the rows that are updated
// rather than added (network observations, today's machine states), it
// returns { table: rows[] } for that slice. It uses the seed's own row
// builders (telemetry.js) at the seed's rates, spread over the hours of the
// day the same way, so a trickled hour looks like a seeded one. The same
// slice always gives the same rows.

const { createRng } = require("./random");
const t = require("./telemetry");
const { desktopAppsFor, sitesFor } = require("./world");
// SHIELD: the command center's apps (app-protection.js).
const { liveAppProtectionRows } = require("./app-protection");
// SHIELD: Edge, Tetragon and sandbox events; the cluster's metrics, requests and logs.
const { liveRuntimeSecurity } = require("./runtime-security");
const { liveInteractions } = require("./observability");
const { liveInfra } = require("./infra");
// SHIELD: cloud metrics — the CloudWatch series between resets.
const { cloudMetricRows } = require("./security-ops");

const MINUTE = 60_000;
const { HOUR } = t;

const hourOf = (ms) => new Date(ms).getUTCHours();
const isWeekend = (ms) => [0, 6].includes(new Date(ms).getUTCDay());
const sumOf = (hours) => hours.reduce((n, [, w]) => n + w, 0);
const weightAt = (hours, ms) => (hours.find(([h]) => h === hourOf(ms)) || [0, 0])[1];

/**
 * How many of something that happens `perDay` times a day, spread over
 * `hours`, fall in the slice: the expected number, rounded up or down at
 * random in proportion, so small rates still happen now and then.
 */
function countIn(rng, perDay, hours, from, to) {
	const mid = from + (to - from) / 2;
	const expected = perDay * (weightAt(hours, mid) / sumOf(hours)) * ((to - from) / HOUR);
	const whole = Math.floor(expected);
	return whole + (rng.chance(expected - whole) ? 1 : 0);
}

/**
 * The LLM applications answer customers around the clock, so a live window
 * is never empty: never fewer than this many calls an hour across all of them,
 * however quiet the hour. Below the seed's working-day rate, so busy hours
 * look the same as seeded ones.
 */
const APP_FLOOR_PER_HOUR = 36;

/**
 * The moments of `perHour` calls an hour that fall in the slice: one per
 * interval, each somewhere in its interval, so calls arrive steadily rather
 * than in clumps and gaps, however the minutes are sliced.
 */
function callMoments(rng, from, to, perHour) {
	const every = Math.max(1000, Math.round(HOUR / perHour));
	const out = [];
	for (let tick = Math.ceil((from + 1) / every) * every; tick <= to; tick += every) {
		out.push(tick - rng.int(0, Math.min(every, tick - from) - 1));
	}
	return out;
}

/**
 * A coding session's spans are exported when it ends, so a session that ends
 * in the slice may have begun a few minutes before it. That keeps sessions
 * minutes long when the slices are short.
 */
const SESSION_LOOKBACK_MS = 8 * MINUTE;

/** Machines check in every five minutes, whatever the slice length. */
const CHECK_IN_MS = 5 * MINUTE;

/** A moment in the slice, never at its start (the previous slice owns that). */
const momentIn = (rng, from, to) => from + rng.int(1, Math.max(1, to - from));

/**
 * Every row for the slice (from, to].
 *
 * @param world    buildWorld()
 * @param options  { from: ms, to: ms, tenant: databaseConfigId, scale?: number,
 *                   existing?: { network?: rows[], machineStates?: rows[] } }
 */
function generateLiveSlice(world, { from, to, tenant, scale = 1, existing = {} }) {
	if (!tenant) throw new Error("generateLiveSlice needs the demo database config id");
	if (!(to > from)) throw new Error("generateLiveSlice needs a slice with to after from");
	const rng = createRng(`${world.seed}:live:${from}:${to}`);
	const ctx = { now: to, days: 1, tenant, scale };
	const weekend = isWeekend(to);
	const out = {
		otel_traces: [],
		shield360_evaluation: [],
		shield360_evaluation_coverage: [],
		shield360_inspection_findings: [],
		shield360_agent_tool_calls: [],
		shield360_ai_code_provenance: [],
		shield360_collector_usage: [],
		shield360_collector_output_sessions: [],
		shield360_collector_app_activity: [],
		shield360_collector_site_activity: [],
		shield360_collector_browsing_visits: [],
		shield360_collector_network_observations: [],
		shield360_collector_machine_states: [],
		shield360_collector_heartbeats: [],
		shield360_guard_events: [],
		shield360_injection_events: [],
		shield360_policy_violations: [],
		// SHIELD: the command center's apps keep reporting their guards and packages (app-protection.js).
		shield360_guard_heartbeats: [],
		shield360_rasp_components: [],
		shield360_rasp_events: [],
		shield360_rasp_vulnerabilities: [],
		// SHIELD: everything the runtime pages and the log explorer read.
		otel_logs: [],
		otel_metrics_gauge: [],
		otel_metrics_sum: [],
		shield360_ai_interactions: [],
	};

	// The LLM applications run around the clock, busiest in the working day,
	// and never quiet enough to leave the live traffic map without agents.
	const dayFactor = (weekend ? 0.25 : 1) * scale;
	const seededPerHour = world.applications.reduce((n, app) => n + app.perDay * dayFactor, 0) * (weightAt(t.ALL_HOURS, from + (to - from) / 2) / sumOf(t.ALL_HOURS));
	const byVolume = world.applications.map((a) => [a, a.perDay]);
	// SHIELD: plus every model of every application at least every twenty
	// minutes (telemetry.js modelCheckIns), so the materializer's hour of
	// traces always lists the models the inventory accepted.
	const calls = callMoments(rng, from, to, Math.max(seededPerHour, APP_FLOOR_PER_HOUR * scale)).map((ts) => ({ ts }));
	for (const checkIn of t.modelCheckIns(world, from, to)) calls.push(checkIn);
	for (const call of calls) {
		const app = call.app || rng.weighted(byVolume);
		const span = t.applicationSpan(rng, world, app, call.ts, call.model);
		out.otel_traces.push(span);
		if (t.EVALUATED_SERVICES.includes(span.ServiceName) && span.SpanName.startsWith("chat ")) {
			if (rng.chance(0.12)) {
				const row = t.evaluationRow(rng, world, to, span);
				out.shield360_evaluation.push(row);
				out.shield360_evaluation_coverage.push(t.coverageRow(span, Date.parse(`${row.created_at.replace(" ", "T")}Z`), "evaluated", "ok"));
			} else {
				out.shield360_evaluation_coverage.push(t.coverageRow(span, Date.parse(span.Timestamp), "skipped", "sample"));
			}
		}
		if (t.INSPECTED_SERVICES[span.ServiceName] && span.SpanName.startsWith("chat ") && rng.chance(0.04)) {
			out.shield360_inspection_findings.push(t.inspectionFinding(rng, ctx, span));
		}
	}

	// Coding-agent sessions that ended in the slice (and began at most a few
	// minutes before it).
	const sessions = { spans: out.otel_traces, provenance: out.shield360_ai_code_provenance, rework: [], findings: [], outputSessions: out.shield360_collector_output_sessions };
	const sessionSpan = Math.max(to - from, SESSION_LOOKBACK_MS);
	for (const person of world.people.filter((p) => p.coder && !t.isSilent(p))) {
		const n = countIn(rng, (weekend ? 0.2 : 1.5) * person.intensity * scale, t.WORK_HOURS, from, to);
		for (let i = 0; i < n; i++) {
			const begin = to - rng.int(Math.ceil(sessionSpan / 2), sessionSpan - 1);
			t.codingSession(rng, world, ctx, person, begin, sessions, to - begin);
		}
	}

	// Every running machine checks in once per five minutes. A shorter slice
	// that ends between check-ins still carries one heartbeat (the first
	// machine's), since the trickle resumes from the latest heartbeat.
	const checkIn = to - from >= CHECK_IN_MS || Math.floor(from / CHECK_IN_MS) !== Math.floor(to / CHECK_IN_MS);
	let marked = false;
	for (const person of world.people) {
		if (t.isSilent(person)) continue;
		const id = t.collectorIdentity(tenant, person);
		if (checkIn || !marked) out.shield360_collector_heartbeats.push(t.heartbeatRow(id, momentIn(rng, from, to)));
		marked = true;
		const dayScale = (weekend ? 0.3 : 1) * scale;
		if (person.coder) {
			const n = countIn(rng, 7.5 * person.intensity * dayScale, t.WORK_HOURS, from, to);
			for (let i = 0; i < n; i++) out.shield360_collector_usage.push(t.usageRow(rng, world, id, person, momentIn(rng, from, to)));
		} else {
			const n = countIn(rng, 4 * person.intensity * dayScale, t.WORK_HOURS, from, to);
			for (let i = 0; i < n; i++) out.shield360_collector_usage.push(t.desktopUsageRow(rng, world, id, person, momentIn(rng, from, to)));
		}
		const apps = countIn(rng, 1.6 * dayScale, t.WORK_HOURS, from, to);
		for (let i = 0; i < apps; i++) {
			const appName = person.coder ? rng.pick([person.codingClient.app, "ChatGPT"]) : rng.chance(0.6) ? "ChatGPT" : rng.pick(desktopAppsFor(world, person));
			const seconds = Math.min(Math.round(rng.int(120, 900) * person.intensity), Math.floor((to - from) / 1000));
			out.shield360_collector_app_activity.push(t.appActivityRow(rng, id, appName, momentIn(rng, from, to), seconds));
		}
		const sites = countIn(rng, 2 * dayScale, t.WORK_HOURS, from, to);
		for (let i = 0; i < sites; i++) {
			const site = rng.weighted(sitesFor(world, person).map((x) => [x, x.weight]));
			const seconds = Math.min(Math.round(rng.int(60, 900) * person.intensity), Math.floor((to - from) / 1000));
			const visit = t.siteRows(rng, id, site, momentIn(rng, from, to), seconds);
			out.shield360_collector_site_activity.push(visit.activity);
			out.shield360_collector_browsing_visits.push(visit.browsing);
		}
	}

	// The agents behind the gateway keep working.
	for (const agent of t.GATEWAY_AGENTS) {
		const n = countIn(rng, agent.perDay * (weekend ? 0.3 : 1) * scale, t.ALL_HOURS, from, to);
		for (let i = 0; i < n; i++) out.shield360_agent_tool_calls.push(t.toolCallRow(rng, ctx, agent, momentIn(rng, from, to)));
	}

	// Guardrail decisions, at the seed's rates (420, 70 and 45 over 28 days).
	const coders = world.people.filter((p) => p.coder && !t.isSilent(p));
	const awake = world.people.filter((p) => !t.isSilent(p));
	for (let i = countIn(rng, 15 * scale, t.WORK_HOURS, from, to); i > 0; i--) out.shield360_guard_events.push(t.guardRow(rng, world, ctx, rng.pick(awake), momentIn(rng, from, to)));
	for (let i = countIn(rng, 2.5 * scale, t.WORK_HOURS, from, to); i > 0; i--) out.shield360_injection_events.push(t.injectionRow(rng, ctx, rng.pick(coders), momentIn(rng, from, to)));
	for (let i = countIn(rng, 1.6 * scale, t.WORK_HOURS, from, to); i > 0; i--) out.shield360_policy_violations.push(t.violationRow(rng, ctx, rng.pick(coders), momentIn(rng, from, to)));

	// SHIELD: the apps' guard heartbeats and daily package reports, so protection stays "reporting" between resets.
	const protection = liveAppProtectionRows(world, { from, to, tenant });
	out.shield360_guard_heartbeats.push(...protection.shield360_guard_heartbeats);
	out.shield360_rasp_components.push(...protection.shield360_rasp_components);
	out.shield360_rasp_events.push(...protection.shield360_rasp_events);
	out.shield360_rasp_vulnerabilities.push(...protection.shield360_rasp_vulnerabilities);

	// SHIELD: on their own random stream, so nothing above moves. Requests and
	// Edge traffic arrive steadily; findings at the seed's daily rates.
	const extra = createRng(`${world.seed}:live-extra:${from}:${to}`);
	const runtime = liveRuntimeSecurity(extra, { from, to, callMoments, countIn, hours: t.ALL_HOURS });
	const cluster = liveInfra(world, { from, to, callMoments });
	out.otel_traces.push(...runtime.spans, ...cluster.spans);
	out.otel_logs.push(...runtime.logs, ...cluster.logs);
	out.otel_metrics_gauge.push(...cluster.gauge);
	// SHIELD: the AWS account's CloudWatch series keep arriving, as the pull would write them (security-ops.js).
	out.otel_metrics_gauge.push(...cloudMetricRows(from, to));
	out.otel_metrics_sum.push(...cluster.sum);
	out.shield360_ai_interactions.push(...liveInteractions(extra, world, { from, to, tenant, countIn, hours: t.WORK_HOURS }));

	// Scripts still talking to the AI APIs: their observation is seen again
	// (three times in ten per five minutes on a weekday).
	const seenAgain = Math.min(1, 0.3 * ((to - from) / (5 * MINUTE)) * (weekend ? 0.2 : 1));
	for (const row of existing.network || []) {
		if (!rng.chance(seenAgain)) continue;
		out.shield360_collector_network_observations.push({ ...row, last_seen: new Date(momentIn(rng, from, to)).toISOString(), samples: Number(row.samples || 0) + rng.int(1, 12) });
	}
	// Machines in use today stay active until now, within the working day.
	const workday = !weekend && hourOf(to) >= 8 && hourOf(to) < 19;
	const quiet = new Set(world.people.filter(t.isSilent).map((p) => p.hostName));
	for (const row of existing.machineStates || []) {
		if (!workday || row.state !== "active" || quiet.has(row.host_name)) continue;
		out.shield360_collector_machine_states.push({ ...row, ended_at: new Date(to).toISOString() });
	}
	return out;
}

/** The slices to fill from the last one written up to now, at most `maxSlices` (oldest first). */
function slicesToFill(lastEnd, now, sliceMs = 5 * MINUTE, maxSlices = 12) {
	const end = Math.floor(now / sliceMs) * sliceMs;
	const start = Math.max(Math.floor(lastEnd / sliceMs) * sliceMs, end - maxSlices * sliceMs);
	const out = [];
	for (let s = start; s < end; s += sliceMs) out.push({ from: s, to: s + sliceMs });
	return out;
}

module.exports = { generateLiveSlice, slicesToFill, countIn, APP_FLOOR_PER_HOUR };
