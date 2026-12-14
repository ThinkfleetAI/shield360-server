// ClickHouse rows for the demo: what Shield360 would have collected from
// Northwind over the last few weeks.
//
// Pure: given the world, a seed and "now", returns { table: rows[] }. Every
// timestamp is relative to `now`, so charts always show recent activity, and
// nothing is ever in the future. Row shapes follow the tables' DDL
// (lib/platform/otlp/schema.ts, lib/platform/collector/schema.ts, the
// clickhouse/migrations); the loader drops any key a table does not have.

const { createHash } = require("node:crypto");
const { createRng } = require("./random");
const { desktopAppsFor, isRoughRelease, planFor, releaseOf, sitesFor } = require("./world");
const { m365CopilotRows } = require("./m365-copilot");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const iso = (ms) => new Date(ms).toISOString();
const day = (ms) => iso(ms).slice(0, 10);

/** UTC midnight `daysAgo` days before `now`. */
function dayStart(now, daysAgo) {
	const d = new Date(now - daysAgo * DAY);
	return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** The first day of `now`'s month (UTC), as a YYYY-MM-DD day. */
function monthStartDay(now) {
	const d = new Date(now);
	return day(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

const isWeekend = (ms) => [0, 6].includes(new Date(ms).getUTCDay());

/** A moment in working hours on that day, never after `now`; null when the day has not got there yet. */
const WORK_HOURS = [[8, 2], [9, 5], [10, 7], [11, 7], [12, 4], [13, 6], [14, 7], [15, 7], [16, 6], [17, 3], [18, 1], [20, 1]];
// Customer-facing apps run around the clock, busiest in the working day.
const ALL_HOURS = [...WORK_HOURS, [0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 1], [7, 1], [19, 1], [21, 1], [22, 1], [23, 1]];

function workMoment(rng, start, now, hours = WORK_HOURS) {
	const hour = rng.weighted(hours);
	const ms = start + hour * HOUR + rng.int(0, HOUR - 1);
	return ms <= now ? ms : null;
}

function costOf(models, model, inTokens, outTokens) {
	const price = models[model] || { input: 0, output: 0 };
	return (inTokens / 1e6) * price.input + (outTokens / 1e6) * price.output;
}

const money = (n) => Number(n.toFixed(6));

/** Shared columns every collector table carries. */
function collectorIdentity(tenant, person) {
	return {
		database_config_id: tenant,
		// The enrolled device's id (postgres.js devices), as the collector reports it: the fleet joins on it.
		collector_id: `demo_device_${person.index}`,
		host_name: person.hostName,
		user_name: person.userName,
		os_type: person.osType,
		environment: "production",
		collector_version: "1.14.2",
	};
}

// ---------------------------------------------------------------- LLM apps

/** One call an LLM application made at `ts`. Shared by the nightly seed and the live trickle. */
function applicationSpan(rng, world, app, ts, forcedModel) {
	const owners = world.people.filter((p) => p.department === app.department);
	// SHIELD: a caller may name the model (live.js modelCheckIns); otherwise by the app's weights.
	const model = forcedModel || rng.weighted(app.models);
	const embedding = model.startsWith("text-embedding");
	const inTokens = rng.int(app.inTokens[0], app.inTokens[1]);
	const outTokens = embedding ? 0 : rng.int(app.outTokens[0], app.outTokens[1]);
	// SHIELD: a rough release fails more often (world.js), still one draw per call.
	const failed = rng.chance(isRoughRelease(app.service, ts) ? 0.04 : 0.015);
	const meta = world.models[model];
	const owner = rng.pick(owners);
	return {
		Timestamp: iso(ts),
		TraceId: rng.hex(32),
		SpanId: rng.hex(16),
		ParentSpanId: "",
		TraceState: "",
		SpanName: `${embedding ? "embeddings" : "chat"} ${model}`,
		SpanKind: "SPAN_KIND_CLIENT",
		ServiceName: app.service,
		ResourceAttributes: {
			"service.name": app.service,
			"deployment.environment": "production",
			"telemetry.sdk.name": "shield360",
			"telemetry.sdk.language": app.language,
			"telemetry.sdk.version": "1.36.0",
			"k8s.cluster.name": "northwind-prod",
			// SHIELD: the release the app was running, for Releases and deploy markers.
			"service.version": releaseOf(app.service, ts),
		},
		ScopeName: "shield360.otel",
		ScopeVersion: "1.36.0",
		SpanAttributes: {
			"gen_ai.system": meta.provider,
			"gen_ai.provider.name": meta.provider,
			"gen_ai.operation.name": embedding ? "embeddings" : "chat",
			"gen_ai.request.model": model,
			"gen_ai.response.model": model,
			"gen_ai.application_name": app.service,
			"gen_ai.environment": "production",
			"gen_ai.usage.input_tokens": String(inTokens),
			"gen_ai.usage.output_tokens": String(outTokens),
			"gen_ai.usage.total_tokens": String(inTokens + outTokens),
			"gen_ai.usage.cost": String(money(costOf(world.models, model, inTokens, outTokens))),
			"gen_ai.request.temperature": "0.2",
			"gen_ai.user.name": owner.userName,
		},
		Duration: Math.round((embedding ? rng.int(40, 200) : rng.int(400, 9000) + outTokens * 8) * 1e6),
		StatusCode: failed ? "STATUS_CODE_ERROR" : "STATUS_CODE_OK",
		StatusMessage: failed ? rng.pick(["Rate limit reached for requests", "Request timed out", "Upstream returned 529 overloaded"]) : "",
	};
}

/**
 * SHIELD: how often every model of every application is called, at the least.
 * The agents materializer reads an application's models from its last hour of
 * traces, and the inventory compares them with what was accepted: at night a
 * model with a small share (invoice-extractor's gemini-2.5-pro) could miss a
 * whole hour, and the inventory then raised "AI application changed" for a
 * model list that had not changed. Twenty minutes keeps every model in every
 * hour, however quiet.
 */
const MODEL_CHECK_IN_MS = 20 * 60 * 1000;

/**
 * The calls that keep each application's every model in view, in (from, to]:
 * one per model every MODEL_CHECK_IN_MS, at a fixed offset per model so they
 * do not all land on the same minute. The same for any slicing of the time.
 */
function modelCheckIns(world, from, to) {
	const out = [];
	world.applications.forEach((app, a) => {
		app.models.forEach(([model], j) => {
			const offset = (((a * 7 + j * 11) % 19) * 60 + 23) * 1000;
			const first = Math.ceil((from + 1 - offset) / MODEL_CHECK_IN_MS) * MODEL_CHECK_IN_MS + offset;
			for (let ts = first; ts <= to; ts += MODEL_CHECK_IN_MS) out.push({ app, model, ts });
		});
	});
	return out.sort((x, y) => x.ts - y.ts);
}

/** The seed's last two hours of model check-ins, with the sampling coverage rows the evaluated ones carry. */
function checkInSpans(world, ctx) {
	const rng = createRng(`${world.seed}:check-ins:${ctx.now}`);
	const spans = modelCheckIns(world, ctx.now - 2 * HOUR, ctx.now).map(({ app, model, ts }) => applicationSpan(rng, world, app, ts, model));
	const coverage = spans
		.filter((span) => EVALUATED_SERVICES.includes(span.ServiceName) && span.SpanName.startsWith("chat "))
		.map((span) => coverageRow(span, Date.parse(span.Timestamp), "skipped", "sample"));
	return { spans, coverage };
}

function applicationSpans(world, ctx) {
	const rng = createRng(`${world.seed}:apps`);
	const rows = [];
	for (const app of world.applications) {
		for (let d = ctx.days - 1; d >= 0; d--) {
			const start = dayStart(ctx.now, d);
			const volume = Math.round(app.perDay * (isWeekend(start) ? 0.25 : 1) * rng.float(0.8, 1.2) * ctx.scale);
			for (let i = 0; i < volume; i++) {
				const ts = workMoment(rng, start, ctx.now, ALL_HOURS);
				if (ts === null) continue;
				rows.push(applicationSpan(rng, world, app, ts));
			}
		}
	}
	return rows;
}

// ------------------------------------------------------------- evaluations

const EVALUATED_SERVICES = ["support-assistant", "contract-reviewer", "sales-email-drafter", "analytics-copilot"];
const EVALUATION_TYPES = ["Hallucination", "Bias", "Toxicity"];
const ISSUES = {
	Hallucination: ["factual_inaccuracy", "unsupported_claim", "contradiction"],
	Bias: ["tone_bias"],
	Toxicity: ["harsh_language"],
};

/**
 * Auto-evaluations of a sample of the LLM applications' chat spans, as the
 * evaluation job stores them (lib/platform/evaluation/index.ts
 * storeEvaluation): one row per span, a verdict per evaluation type, scores
 * and the judge's cost. Explanations are generic: no prompt or response is
 * quoted.
 */
function evaluationRows(world, ctx, appRows) {
	const rng = createRng(`${world.seed}:evaluations`);
	const rows = [];
	const coverage = [];
	for (const span of appRows) {
		if (!EVALUATED_SERVICES.includes(span.ServiceName) || !span.SpanName.startsWith("chat ")) continue;
		if (!rng.chance(0.12)) {
			// Outside the sample: recorded as skipped, as the in-flight evaluator does.
			coverage.push(coverageRow(span, Date.parse(span.Timestamp), "skipped", "sample"));
			continue;
		}
		const row = evaluationRow(rng, world, ctx.now, span);
		rows.push(row);
		coverage.push(coverageRow(span, Date.parse(`${row.created_at.replace(" ", "T")}Z`), "evaluated", "ok"));
	}
	return { rows, coverage };
}

/**
 * What became of one span the in-flight evaluator considered
 * (lib/platform/evaluation/in-flight/coverage.ts): ids, an outcome and a
 * reason, never content. The demo organisation does not store prompts and
 * responses, so its evaluations run as spans arrive and the Evaluations
 * page's coverage panel reads these rows.
 */
function coverageRow(span, at, outcome, reason) {
	return {
		created_at: iso(at).replace("T", " ").slice(0, 19),
		span_id: span.SpanId,
		trace_id: span.TraceId,
		span_time: span.Timestamp,
		service_name: span.ServiceName,
		outcome,
		reason,
	};
}

/** The auto-evaluation of one span, a few minutes after it, never after `now`. */
function evaluationRow(rng, world, now, span) {
	const at = Math.min(Date.parse(span.Timestamp) + rng.int(60, 600) * 1000, now);
	const evaluations = EVALUATION_TYPES.map((evaluation) => {
		const flagged = rng.chance(evaluation === "Hallucination" ? 0.05 : 0.01);
		const score = flagged ? Number(rng.float(0.55, 0.9).toFixed(2)) : Number(rng.float(0, 0.2).toFixed(2));
		const classification = flagged ? rng.pick(ISSUES[evaluation]) : "none";
		return {
			evaluation,
			classification,
			verdict: flagged ? "yes" : "no",
			score,
			explanation: flagged ? `Score ${score} because the response includes a ${classification.replace(/_/g, " ")} the context does not support.` : `Score ${score} because no ${evaluation.toLowerCase()} was found.`,
		};
	});
	const promptTokens = rng.int(900, 4200);
	const completionTokens = rng.int(80, 260);
	return {
		span_id: span.SpanId,
		created_at: iso(at).replace("T", " ").slice(0, 19),
		meta: {
			model: "openai/gpt-4o-mini",
			traceTimeStamp: span.Timestamp,
			ruleIds: "",
			contextIds: "",
			contextApplied: "no",
			// Content is not stored in the demo organisation, so spans are evaluated as they arrive.
			source: "in_flight",
			"service.name": span.ServiceName,
			promptTokens: String(promptTokens),
			completionTokens: String(completionTokens),
			cost: costOf(world.models, "gpt-4o-mini", promptTokens, completionTokens).toFixed(8),
		},
		"evaluationData.evaluation": evaluations.map((e) => e.evaluation),
		"evaluationData.classification": evaluations.map((e) => e.classification),
		"evaluationData.explanation": evaluations.map((e) => e.explanation),
		"evaluationData.verdict": evaluations.map((e) => e.verdict),
		scores: Object.fromEntries(evaluations.map((e) => [e.evaluation, e.score])),
	};
}

// ---------------------------------------------------- sensitive-data scans

/** Applications whose prompts carry customer details now and then. */
const INSPECTED_SERVICES = { "support-assistant": ["email", "phone", "postal_address", "payment_card"], "sales-email-drafter": ["email", "phone", "person_name"], "contract-reviewer": ["person_name", "postal_address", "bank_account"] };
const ENTITY_SEVERITY = { payment_card: "critical", bank_account: "high", postal_address: "medium", phone: "medium", email: "medium", person_name: "low" };

/**
 * What the scheduled sensitive-data scan found in an application's span
 * (connectors/inspection/findings.ts): the kind, where and a hash. Never the
 * value, and no excerpt (none is stored unless an organisation opts in).
 */
function inspectionFinding(rng, ctx, span) {
	const entity = rng.pick(INSPECTED_SERVICES[span.ServiceName]);
	const foundAt = Math.min(Date.parse(span.Timestamp) + rng.int(5, 30) * 60 * 1000, ctx.now);
	return {
		database_config_id: ctx.tenant,
		scan_id: `scan-${iso(foundAt).slice(0, 13).replace(/[-T]/g, "")}`,
		connector_type: "builtin-inspection",
		subject_id: span.SpanId,
		source: "otel_traces",
		field: rng.pick(["gen_ai.input.messages", "gen_ai.output.messages"]),
		entity,
		severity: ENTITY_SEVERITY[entity],
		confidence: Number(rng.float(0.8, 0.99).toFixed(2)),
		start: rng.int(10, 900),
		length: rng.int(8, 40),
		match_hash: rng.hex(16),
		excerpt: "",
		rule_id: entity,
		user_name: span.SpanAttributes["gen_ai.user.name"] || "",
		host_name: "",
		// SHIELD: security per app — the app whose span it was.
		service_name: span.ServiceName,
		found_at: iso(foundAt).replace("T", " ").slice(0, 23),
	};
}

function inspectionRows(world, ctx, appRows) {
	const rng = createRng(`${world.seed}:inspection`);
	return appRows.filter((s) => INSPECTED_SERVICES[s.ServiceName] && s.SpanName.startsWith("chat ") && rng.chance(0.04)).map((s) => inspectionFinding(rng, ctx, s));
}

// ------------------------------------------------------ agent gateway calls

/**
 * The agents behind the gateway and what they call (postgres.js agents and
 * grants hold the same ids). Each has a few calls refused: a tool its grant
 * does not include. `get_page` is granted to the triage bot and never called,
 * so least privilege has something to narrow.
 */
const GATEWAY_AGENTS = [
	{ id: "demo_agent_triage", name: "support-triage-bot", resource: "demo_tool_docs", perDay: 40, tools: [["search", 1]], denied: ["create_page"] },
	{ id: "demo_agent_release", name: "release-notes-writer", resource: "demo_tool_github", perDay: 8, tools: [["list_pull_requests", 1], ["get_pull_request", 3]], denied: ["merge_pull_request"] },
	{ id: "demo_agent_analyst", name: "orders-analyst", resource: "demo_tool_postgres", perDay: 18, tools: [["query", 5], ["list_tables", 1]], denied: ["execute"] },
];

/** One call an agent made through the gateway: names, outcome, sizes and timing, never arguments or results. */
function toolCallRow(rng, ctx, agent, ts) {
	const denied = rng.chance(0.03);
	const failed = !denied && rng.chance(0.02);
	const tool = denied ? rng.pick(agent.denied) : rng.weighted(agent.tools);
	return {
		database_config_id: ctx.tenant,
		agent_id: agent.id,
		agent_name: agent.name,
		// The gateway's own method name (agent-gateway/audit.ts): readers such as
		// Access not used and the sequence-policy scanner match on it.
		method: "call_tool",
		tool,
		resource_id: agent.resource,
		resource_kind: "tool_resource",
		outcome: denied ? "denied" : failed ? "error" : "ok",
		error: denied ? "Tool not granted" : failed ? "Upstream timed out" : "",
		query: "",
		result_count: denied || failed ? 0 : rng.int(1, 40),
		args_bytes: rng.int(60, 600),
		result_bytes: denied || failed ? 0 : rng.int(400, 24000),
		duration_ms: rng.int(80, failed ? 30000 : 2400),
		created_at: iso(ts).replace("T", " ").slice(0, 23),
		redactions: rng.chance(0.05) ? rng.int(1, 3) : 0,
	};
}

function toolCallRows(world, ctx) {
	const rng = createRng(`${world.seed}:gateway`);
	const rows = [];
	for (const agent of GATEWAY_AGENTS) {
		for (let d = ctx.days - 1; d >= 0; d--) {
			const start = dayStart(ctx.now, d);
			const volume = Math.round(agent.perDay * (isWeekend(start) ? 0.3 : 1) * rng.float(0.7, 1.3) * ctx.scale);
			for (let i = 0; i < volume; i++) {
				const ts = workMoment(rng, start, ctx.now, ALL_HOURS);
				if (ts !== null) rows.push(toolCallRow(rng, ctx, agent, ts));
			}
		}
	}
	return rows;
}

// ------------------------------------------------------------ coding agents

const TOOLS = ["Read", "Edit", "Bash", "Grep", "Write", "Glob", "WebFetch"];
const LANGUAGES = ["typescript", "python", "go", "sql", "hcl", "yaml"];
const COMMIT_TITLES = [
	"Add retry with backoff to the order sync",
	"Fix rounding in invoice totals",
	"Paginate the inventory export",
	"Cache product lookups for the storefront",
	"Validate webhook payloads before processing",
	"Move forecast features to the new warehouse schema",
	"Tighten IAM policy for the ETL role",
	"Speed up the nightly reconciliation query",
];

/**
 * One coding-agent session that began at `begin`: its spans, the AI-written
 * lines it left (provenance), commits that needed rework, cost findings and
 * the collector's view of it. Shared by the nightly seed and the live trickle
 * (`maxDurationMs` keeps a live session inside the minutes it covers).
 */
function codingSession(rng, world, ctx, person, begin, out, maxDurationMs = Infinity) {
	const client = rng.chance(0.85) ? person.codingClient : rng.pick(world.codingClients);
	const model = rng.pick(client.models);
	const sessionId = `${client.client}-${rng.hex(12)}`;
	const traceId = rng.hex(32);
	const sessionSpanId = rng.hex(16);
	const repo = rng.pick(world.repositories);
	const durationMs = Math.min(rng.int(4, 95) * 60 * 1000, maxDurationMs);
	const turns = rng.int(4, 30);
	const toolCalls = rng.int(turns, turns * 4);
	const edits = rng.int(1, 12);
	const subagents = rng.chance(0.25) ? rng.int(1, 3) : 0;
	// No session bypasses permission prompts (bypassPermissions or
	// acceptEdits, compliance/coding-agents.ts BYPASS_MODES): the managed
	// settings forbid it since the bypass finding was closed
	// (lib/compliance.js), so the coding-agent oversight control is met.
	const permissionMode = rng.weighted([["default", 8], ["plan", 2]]);
	const resource = {
		"service.name": client.client,
		"gen_ai.agent.name": client.client,
		"telemetry.distro.name": "shield360-cli",
		"telemetry.sdk.name": "shield360",
		"coding_agent.session.id": sessionId,
		"coding_agent.client": client.client,
		"coding_agent.os_user": person.userName,
		"coding_agent.content_capture_mode": "off",
		"coding_agent.billing.mode": client.authType.includes("api") ? "api" : "subscription",
		"gen_ai.user.name": person.userName,
		"host.name": person.hostName,
		"deployment.environment": "production",
	};
	const base = (name, offsetMs, durMs, attrs, parent = sessionSpanId) => ({
		Timestamp: iso(Math.min(begin + offsetMs, ctx.now)),
		TraceId: traceId,
		SpanId: name === "coding_agent.session" ? sessionSpanId : rng.hex(16),
		ParentSpanId: name === "coding_agent.session" ? "" : parent,
		TraceState: "",
		SpanName: name,
		SpanKind: "SPAN_KIND_INTERNAL",
		ServiceName: client.client,
		ResourceAttributes: resource,
		ScopeName: "shield360.coding_agent",
		ScopeVersion: "1.14.2",
		SpanAttributes: {
			"coding_agent.session.id": sessionId,
			"coding_agent.client": client.client,
			"gen_ai.user.name": person.userName,
			"vcs.repository.url.full": repo,
			"code.cwd": `/Users/${person.userName}/src/${repo.split("/").pop()}`,
			...attrs,
		},
		Duration: Math.round(durMs * 1e6),
		StatusCode: "STATUS_CODE_OK",
		StatusMessage: "",
	});

	let sessionCost = 0;
	let inTotal = 0;
	let outTotal = 0;
	for (let t = 0; t < turns; t++) {
		const inT = rng.int(3000, 40000);
		const outT = rng.int(200, 4000);
		const cost = costOf(world.models, model, inT, outT);
		sessionCost += cost;
		inTotal += inT;
		outTotal += outT;
		out.spans.push(base("coding_agent.llm.turn", (durationMs * t) / turns, rng.int(2000, 30000), {
			"gen_ai.request.model": model,
			"gen_ai.usage.input_tokens": String(inT),
			"gen_ai.usage.output_tokens": String(outT),
			"gen_ai.usage.total_tokens": String(inT + outT),
			"gen_ai.usage.cost": String(money(cost)),
		}));
	}
	for (let c = 0; c < toolCalls; c++) {
		out.spans.push(base("coding_agent.tool.call", rng.int(0, durationMs), rng.int(50, 20000), {
			"gen_ai.tool.name": rng.weighted([[TOOLS[0], 6], [TOOLS[1], 5], [TOOLS[2], 4], [TOOLS[3], 3], [TOOLS[4], 2], [TOOLS[5], 2], [TOOLS[6], 1]]),
		}));
	}
	let added = 0;
	let removed = 0;
	let accepted = 0;
	let rejected = 0;
	let acceptCount = 0;
	let rejectCount = 0;
	for (let e = 0; e < edits; e++) {
		const decision = rng.weighted([["accept", 6], ["auto_accepted", 3], ["reject", 1]]);
		const linesAdded = rng.int(2, 120);
		const linesRemoved = rng.int(0, 40);
		const language = rng.pick(LANGUAGES);
		const at = begin + rng.int(0, durationMs);
		added += linesAdded;
		removed += linesRemoved;
		if (decision === "reject") {
			rejected += linesAdded;
			rejectCount += 1;
		} else {
			accepted += linesAdded;
			acceptCount += 1;
		}
		const editSpan = base("coding_agent.edit.decision", at - begin, 10, {
			"coding_agent.edit.decision": decision,
			"coding_agent.edit.lines.added": String(linesAdded),
			"coding_agent.edit.lines.removed": String(linesRemoved),
			"coding_agent.edit.language": language,
			"coding_agent.edit.tool.name": rng.pick(["Edit", "Write", "MultiEdit"]),
		});
		out.spans.push(editSpan);
		if (at <= ctx.now) {
			out.provenance.push({
				database_config_id: ctx.tenant,
				repo_key: repo.replace(/^https:\/\//, ""),
				file_path: `src/${rng.pick(["api", "lib", "jobs", "models", "web"])}/${rng.pick(["orders", "invoice", "sync", "cache", "forecast", "auth"])}.${language === "typescript" ? "ts" : language === "python" ? "py" : language === "go" ? "go" : "sql"}`,
				fingerprint: rng.hex(16),
				session_id: sessionId,
				vendor: client.vendor,
				user_name: person.userName,
				decision,
				tool: client.tool,
				language,
				model,
				permission_mode: permissionMode,
				written_at: iso(at),
				trace_id: traceId,
				span_id: editSpan.SpanId,
			});
		}
	}
	const commits = rng.chance(0.55) ? rng.int(1, 3) : 0;
	const prs = commits && rng.chance(0.4) ? 1 : 0;
	for (let c = 0; c < commits; c++) {
		const sha = rng.hex(40);
		const at = Math.min(begin + durationMs - rng.int(0, 60000), ctx.now);
		const title = rng.pick(COMMIT_TITLES);
		out.spans.push(base("coding_agent.git.commit", at - begin, 300, {
			"coding_agent.git.commit.sha": sha,
		}));
		// Some AI-written commits need reworking later: the AI code ledger.
		if (rng.chance(0.18)) {
			out.rework.push({
				database_config_id: ctx.tenant,
				repo_key: repo.replace(/^https:\/\//, ""),
				commit_sha: rng.hex(40),
				file_path: `src/${rng.pick(["api", "lib", "jobs"])}/${rng.pick(["orders", "invoice", "sync"])}.ts`,
				committed_at: iso(Math.min(at + rng.int(2, 72) * HOUR, ctx.now)),
				author_kind: rng.chance(0.6) ? "human" : "agent",
				author_login: person.userName,
				author_email: person.email,
				tier: rng.weighted([["high", 2], ["medium", 5], ["low", 3]]),
				signal: rng.weighted([["fix_message", 5], ["churn", 4], ["revert", 1], ["issue_ref", 2]]),
				commit_title: `Fix: ${title.toLowerCase()}`,
				commit_url: `${repo}/commit/${sha.slice(0, 12)}`,
				// Lines of AI-written code a later commit changed: a few per rework, so the rework rate reads as it would.
				ai_lines_changed: rng.int(1, 5),
				human_lines_added: rng.int(0, 40),
				agent_lines_added: rng.int(0, 60),
				session_ids: [sessionId],
				vendors: [client.vendor],
				ai_authors: [person.userName],
				ai_models: [model],
				ai_permission_modes: [permissionMode],
				first_ai_written_at: iso(begin),
				hours_since_ai_write: Number(rng.float(1, 96).toFixed(1)),
				edit_trace_id: traceId,
				edit_span_id: sessionSpanId,
				measured_minutes: Number(rng.float(5, 90).toFixed(1)),
			});
		}
		if (rng.chance(0.08)) {
			out.findings.push({
				database_config_id: ctx.tenant,
				repo_key: repo.replace(/^https:\/\//, ""),
				commit_sha: sha,
				file_path: `src/${rng.pick(["api", "jobs"])}/${rng.pick(["orders", "sync", "export"])}.ts`,
				line: rng.int(10, 400),
				...rng.pick([
					{ rule_id: "n-plus-one-query", cost_driver: "db_iops", severity: "high", title: "Query inside a loop issues one round trip per item", excerpt: "for (const id of ids) { await db.order.findUnique({ where: { id } }) }" },
					{ rule_id: "unbounded-select", cost_driver: "memory", severity: "medium", title: "SELECT without LIMIT loads the whole table", excerpt: "SELECT * FROM inventory_movements" },
					{ rule_id: "debug-logging-hot-path", cost_driver: "log_ingest", severity: "low", title: "Debug logging inside a request hot path", excerpt: "logger.debug(JSON.stringify(payload))" },
					{ rule_id: "polling-loop", cost_driver: "compute", severity: "medium", title: "Tight polling loop without backoff", excerpt: "while (!done) { await check() }" },
				]),
				author_kind: "agent",
				session_id: sessionId,
				edit_trace_id: traceId,
				edit_span_id: sessionSpanId,
				committed_at: iso(at),
			});
		}
	}
	if (prs) {
		const number = rng.int(400, 2400);
		out.spans.push(base("coding_agent.git.pull_request", durationMs, 500, {
			"coding_agent.git.pull_request.url": `${repo}/pulls/${number}`,
			"coding_agent.git.pull_request.number": String(number),
			"coding_agent.git.pull_request.title": rng.pick(COMMIT_TITLES),
		}));
	}
	for (let a = 0; a < subagents; a++) {
		out.spans.push(base("coding_agent.subagent", rng.int(0, durationMs), rng.int(20000, 300000), {
			"coding_agent.agent.id": rng.hex(8),
			"coding_agent.agent.parent_id": sessionId,
		}));
	}
	const outcome = rng.weighted([["completed", 8], ["abandoned", 1], ["interrupted", 1]]);
	out.spans.push(base("coding_agent.session", 0, durationMs, {
		"gen_ai.request.model": model,
		"coding_agent.client.version": client.client === "claude-code" ? "2.1.4" : "1.8.0",
		"coding_agent.session.outcome": outcome,
		"coding_agent.session.duration_ms": String(durationMs),
		"coding_agent.session.tool_call_count": String(toolCalls),
		"coding_agent.session.subagent_count": String(subagents),
		"coding_agent.session.cost_usd": String(money(sessionCost)),
		"coding_agent.session.lines.added": String(added),
		"coding_agent.session.lines.removed": String(removed),
		"coding_agent.session.lines.accepted": String(accepted),
		"coding_agent.session.lines.rejected": String(rejected),
		"coding_agent.session.edit.accept_count": String(acceptCount),
		"coding_agent.session.edit.reject_count": String(rejectCount),
		"coding_agent.session.commit_count": String(commits),
		"coding_agent.session.pr_count": String(prs),
		"coding_agent.user.classification": rng.weighted([["builder", 6], ["explorer", 3], ["reviewer", 1]]),
		"coding_agent.policy.permission_mode": permissionMode,
		"coding_agent.vcs.dirty": rng.chance(0.3) ? "true" : "false",
		"gen_ai.usage.input_tokens": String(inTotal),
		"gen_ai.usage.output_tokens": String(outTotal),
		"gen_ai.conversation.id": sessionId,
		"vcs.ref.head.name": rng.pick(["main", `feature/${rng.hex(6)}`, `fix/${rng.hex(6)}`]),
	}));
	out.outputSessions.push({
		...collectorIdentity(ctx.tenant, person),
		session_id: sessionId,
		source: client.tool,
		repo_path: `/Users/${person.userName}/src/${repo.split("/").pop()}`,
		repository: repo,
		lines_added: accepted,
		lines_removed: removed,
		started_at: iso(begin),
		updated_at: iso(Math.min(begin + durationMs, ctx.now)),
	});
}

function codingAgentData(world, ctx) {
	const rng = createRng(`${world.seed}:coding`);
	const spans = [];
	const provenance = [];
	const rework = [];
	const findings = [];
	const outputSessions = [];
	const coders = world.people.filter((p) => p.coder);

	for (let d = ctx.days - 1; d >= 0; d--) {
		const start = dayStart(ctx.now, d);
		for (const person of coders) {
			if (isSilent(person) && start >= ctx.now - 2 * DAY) continue;
			const sessions = Math.round((isWeekend(start) ? 0.2 : rng.float(0.5, 2.5)) * person.intensity * ctx.scale);
			for (let s = 0; s < sessions; s++) {
				const begin = workMoment(rng, start, ctx.now);
				if (begin === null) continue;
				codingSession(rng, world, ctx, person, begin, { spans, provenance, rework, findings, outputSessions });
			}
		}
	}
	return { spans, provenance, rework, findings, outputSessions };
}

// ------------------------------------------------------- endpoint collector

/**
 * The machine that has gone quiet: it stopped reporting two days ago, so the
 * fleet shows a collector that needs attention and the "collector silent"
 * alert has something to say. Every other machine reports.
 */
const isSilent = (person) => person.index === 17;

const appIdOf = (appName) => `app.${appName.toLowerCase().replace(/[^a-z]/g, "")}`;

/** One response a coding tool recorded on the machine, as the collector reads it from the tool's logs. */
function usageRow(rng, world, id, person, ts) {
	const client = rng.chance(0.85) ? person.codingClient : rng.pick(world.codingClients);
	return {
		...id,
		record_id: rng.hex(24),
		timestamp: iso(ts),
		tool: client.tool,
		model: rng.pick(client.models),
		project: rng.pick(world.repositories).split("/").pop(),
		repository: rng.pick(world.repositories),
		auth_type: client.authType,
		// A company plan only for someone with a seat on it; anyone else is on their own.
		plan: planFor(world, person, client.vendor, client.plan),
		overage_enabled: client.tool === "cursor" ? 1 : 0,
		input_tokens: rng.int(20000, 400000),
		output_tokens: rng.int(2000, 40000),
		cache_read_tokens: rng.int(50000, 1500000),
		cache_write_tokens: rng.int(5000, 120000),
		reasoning_tokens: rng.chance(0.3) ? rng.int(1000, 20000) : 0,
	};
}

/**
 * One response in a desktop chat app (the ChatGPT Team desktop app, or Claude
 * for Legal), as the collector reads it: everyone who does not code still
 * shows responses on their machine.
 */
function desktopUsageRow(rng, world, id, person, ts) {
	const claude = person.department === "Legal";
	return {
		...id,
		record_id: rng.hex(24),
		timestamp: iso(ts),
		tool: claude ? "claude-desktop" : "chatgpt-desktop",
		model: claude ? "claude-sonnet-4-5" : rng.pick(["gpt-4o", "gpt-4o-mini"]),
		project: "",
		repository: "",
		auth_type: "subscription",
		plan: planFor(world, person, claude ? "anthropic" : "openai", "team"),
		overage_enabled: 0,
		input_tokens: rng.int(800, 12000),
		output_tokens: rng.int(200, 2500),
		cache_read_tokens: 0,
		cache_write_tokens: 0,
		reasoning_tokens: 0,
	};
}

/** Time a desktop AI app spent in the foreground. */
function appActivityRow(rng, id, appName, ts, seconds) {
	return { ...id, report_id: rng.hex(20), timestamp: iso(ts), app_id: appIdOf(appName), app_name: appName, seconds, samples: Math.ceil(seconds / 30), idle_seconds: rng.int(0, Math.round(seconds / 5)), timezone: "Europe/London" };
}

function appSpanRow(id, appName, ts, seconds, now) {
	return { ...id, app_id: appIdOf(appName), app_name: appName, started_at: iso(ts), ended_at: iso(Math.min(ts + seconds * 1000, now)), samples: Math.ceil(seconds / 30) };
}

/** Time on an AI website, and the visit the browser recorded. */
function siteRows(rng, id, site, ts, seconds) {
	return {
		activity: { ...id, report_id: rng.hex(20), timestamp: iso(ts), service: site.service, seconds, samples: Math.ceil(seconds / 30), timezone: "Europe/London" },
		browsing: { ...id, visited_at: iso(ts), url: site.url, browser: rng.pick(["chrome", "edge", "safari", "arc"]), visits: rng.int(1, 12), level: "domains" },
	};
}

function heartbeatRow(id, ts) {
	return { ...id, timestamp: iso(ts), mode: "observe", browsing_level: "domains", net_observe: 1, fingerprint_keys: 0, policy_version: "2026.10.1", inspected: 0, blocked: 0 };
}

function collectorData(world, ctx) {
	const rng = createRng(`${world.seed}:collector`);
	const usage = [];
	const appActivity = [];
	const siteActivity = [];
	const browsing = [];
	const network = [];
	const heartbeats = [];
	const appSpans = [];
	const machineStates = [];

	for (const person of world.people) {
		const id = collectorIdentity(ctx.tenant, person);
		for (let d = ctx.days - 1; d >= 0; d--) {
			const start = dayStart(ctx.now, d);
			// Every machine is used every day, lightly at weekends, so each one shows activity in the 24-hour views.
			const light = isWeekend(start) ? 0.3 : 1;
			// The quiet laptop has sent nothing for the last two days.
			if (isSilent(person) && start >= ctx.now - 2 * DAY) continue;

			// Coding-tool usage, as the collector reads it from each tool's logs.
			if (person.coder) {
				const records = Math.max(1, Math.round(rng.int(3, 12) * person.intensity * light * ctx.scale));
				for (let r = 0; r < records; r++) {
					const ts = workMoment(rng, start, ctx.now);
					if (ts === null) continue;
					usage.push(usageRow(rng, world, id, person, ts));
				}
			} else {
				const records = Math.max(1, Math.round(rng.int(2, 6) * person.intensity * light * ctx.scale));
				for (let r = 0; r < records; r++) {
					const ts = workMoment(rng, start, ctx.now);
					if (ts === null) continue;
					usage.push(desktopUsageRow(rng, world, id, person, ts));
				}
			}

			// Desktop AI apps in the foreground, reported per hour.
			const apps = person.coder ? [person.codingClient.app, "ChatGPT"] : rng.chance(0.6) ? ["ChatGPT", rng.pick(desktopAppsFor(world, person))] : [rng.pick(desktopAppsFor(world, person))];
			for (const appName of new Set(apps)) {
				const ts = workMoment(rng, start, ctx.now);
				if (ts === null) continue;
				const seconds = Math.round(rng.int(300, 5400) * person.intensity);
				appActivity.push(appActivityRow(rng, id, appName, ts, seconds));
				if (d < 7) appSpans.push(appSpanRow(id, appName, ts, seconds, ctx.now));
			}

			// AI websites in the browser.
			const siteCount = rng.int(1, 3);
			for (let s = 0; s < siteCount; s++) {
				const site = rng.weighted(sitesFor(world, person).map((x) => [x, x.weight]));
				const ts = workMoment(rng, start, ctx.now);
				if (ts === null) continue;
				const seconds = Math.round(rng.int(120, 3600) * person.intensity);
				const visit = siteRows(rng, id, site, ts, seconds);
				siteActivity.push(visit.activity);
				browsing.push(visit.browsing);
			}

			// Work day on the machine, for the week view.
			if (d < 7) {
				const on = start + rng.int(7, 9) * HOUR;
				const off = Math.min(start + rng.int(17, 19) * HOUR, ctx.now);
				if (on < off) {
					machineStates.push({ ...id, state: "active", started_at: iso(on), ended_at: iso(off) });
					machineStates.push({ ...id, state: "idle", started_at: iso(on + 4 * HOUR), ended_at: iso(Math.min(on + 5 * HOUR, off)) });
				}
			}
		}

		// Scripts calling AI APIs directly, seen on the network.
		if (person.coder || person.department === "Data Science") {
			const first = ctx.now - rng.int(5, ctx.days - 1) * DAY;
			const process = rng.pick(["python3", "node", "curl"]);
			// SHIELD: one provider per process, the one its key is for (SCRIPT_KEYS),
			// so a script's vendor in the inventory never depends on which
			// machine's row is read first. The pick stays so the rest of the
			// stream (and the demo's other data) does not move.
			rng.pick(["openai", "anthropic", "google"]);
			const provider = SCRIPT_PROVIDERS[process];
			network.push({ ...id, process, process_path: rng.pick(["/usr/bin/python3", "/opt/homebrew/bin/node", "/usr/bin/curl"]), pid: rng.int(1000, 90000), os_user: person.userName, provider, first_seen: iso(first), last_seen: iso(ctx.now - rng.int(1, 48) * HOUR), samples: rng.int(10, 900), key_fingerprints: keyPrints(world, provider, process) });
		}

		// Heartbeats: every machine checks in every hour for the last week.
		for (let h = 7 * 24; h >= 0; h--) {
			const ts = ctx.now - h * HOUR - rng.int(0, 5 * 60 * 1000);
			if (isSilent(person) && h < 50) continue; // one laptop has gone quiet
			heartbeats.push(heartbeatRow(id, ts));
		}

		// An app in the foreground in the last few hours, so "When the week
		// happens" has today for everyone who used AI today: one or two app
		// rows a day at random hours left most people's last 24 hours empty.
		// Its own random stream, so the rows above do not change.
		if (!isSilent(person)) {
			const recentRng = createRng(`${world.seed}:recent-app:${person.index}`);
			const appName = person.coder ? person.codingClient.app : "ChatGPT";
			const ts = ctx.now - recentRng.int(1, 5) * HOUR - recentRng.int(0, 50) * 60 * 1000;
			const seconds = Math.round(recentRng.int(600, 2400) * person.intensity);
			appActivity.push(appActivityRow(recentRng, id, appName, ts, seconds));
			appSpans.push(appSpanRow(id, appName, ts, seconds, ctx.now));
		}
	}
	return { usage, appActivity, siteActivity, browsing, network, heartbeats, appSpans, machineStates };
}

// ----------------------------------------------------- guardrail decisions

const SENSITIVE_KINDS = [
	["email,phone-us", 6],
	["api_key", 3],
	["aws-access-key", 1],
	["credit-card", 2],
	["ssn", 1],
	["github-token", 1],
	["connection-string", 1],
	["private-key", 1],
];

const SEQUENCE_POLICIES = [
	{ policy_id: "read-secrets-then-network", policy_name: "Secrets read followed by a network call", severity: "high" },
	{ policy_id: "prod-db-write", policy_name: "Write to a production database from an agent", severity: "critical" },
	{ policy_id: "mass-delete", policy_name: "Recursive delete outside the workspace", severity: "high" },
	{ policy_id: "push-to-main", policy_name: "Direct push to a protected branch", severity: "medium" },
];

/**
 * The browser extension as the device it enrols as (collector/browser-device.ts):
 * hostname `browser:<id>`, the browser as its OS. Its decisions are reported
 * under that device, not the laptop's.
 */
function browserIdentity(tenant, person) {
	return {
		database_config_id: tenant,
		collector_id: `demo_browser_${person.index}`,
		host_name: person.browserHost,
		user_name: person.userName,
		os_type: person.browser,
		environment: "production",
		collector_version: "extension/1.4.0",
	};
}

/**
 * SHIELD: the models outside the approved list, and what reached each through
 * the AI proxy: DeepSeek through OpenRouter, Grok from a developer's Python
 * script, Llama from an internal app.
 */
const UNAPPROVED_ROUTES = { "deepseek-chat": "openrouter", "grok-4": "python3", "llama-3.3-70b": "internal-search" };

/** A guardrail decision on a prompt, tool input or proxied request. */
function guardRow(rng, world, ctx, someone, ts) {
	const drawn = rng.weighted([["extension", 6], ["coding_agent", 3], ["proxy", 1]]);
	const unapproved = rng.chance(0.12);
	// SHIELD: a model outside the approved list is reached where one can be:
	// a developer's coding agent, or through the AI proxy from a script, an
	// internal app or OpenRouter (UNAPPROVED_ROUTES) — never typed into
	// chatgpt.com or gemini.google.com, which do not serve them. A developer
	// makes those calls.
	const source = unapproved && drawn === "extension" ? "proxy" : drawn;
	const developers = world.people.filter((p) => p.coder && !isSilent(p));
	const person = unapproved && !someone.coder ? developers[someone.index % developers.length] : someone;
	const unapprovedModel = unapproved ? rng.pick(Object.keys(UNAPPROVED_ROUTES)) : "";
	const kinds = unapproved ? "" : rng.weighted(SENSITIVE_KINDS);
	// Personal data is masked rather than warned on since the customer-data
	// finding (lib/compliance.js), so nothing is "sent anyway" in the period.
	const action = unapproved ? rng.pick(["block", "warn"]) : rng.weighted([["redact", 6], ["warn", 3], ["block", 2]]);
	return {
		...(source === "extension" ? browserIdentity(ctx.tenant, person) : collectorIdentity(ctx.tenant, person)),
		event_id: rng.hex(24),
		occurred_at: iso(ts),
		source,
		client:
			source === "extension"
				? rng.pick(["chatgpt.com", "claude.ai", "gemini.google.com"])
				: source === "coding_agent"
					? (person.codingClient || world.codingClients[0]).client
					: unapproved
						? UNAPPROVED_ROUTES[unapprovedModel]
						: "proxy",
		action,
		// The targets the product writes (compliance/labels.tsx TARGET_LABELS): a coding agent's tool call, the proxy's request.
		target: source === "extension" ? "prompt" : source === "coding_agent" ? "tool" : "preflight",
		kinds,
		tool: source === "coding_agent" ? rng.pick(["Bash", "Write", "WebFetch"]) : "",
		hook_event: source === "coding_agent" ? "PreToolUse" : "",
		guard_name: unapproved ? "approved-models" : "data-protection",
		session_id: rng.hex(12),
		model: unapproved ? unapprovedModel : rng.pick(Object.keys(world.models)),
		findings: kinds ? String(kinds.split(",").length) : "",
		fingerprints: "",
		subject: "",
		policy_version: "2026.10.1",
		override_reason: "",
	};
}

/** A prompt injection the detector caught in what a coding agent read. */
function injectionRow(rng, ctx, person, ts) {
	return {
		...collectorIdentity(ctx.tenant, person),
		event_id: rng.hex(24),
		occurred_at: iso(ts),
		origin: rng.weighted([["coding_agent", 6], ["gateway", 3], ["api", 1]]),
		client: person.codingClient.client,
		// The detector's own keys (INJECTION_SOURCE_LABELS / INJECTION_CATEGORY_LABELS),
		// so every value reads as a label; it only ever blocks or warns.
		source: rng.pick(["document", "tool_result", "file", "tool_result"]),
		mode: "enforce",
		action: rng.weighted([["block", 4], ["warn", 6]]),
		enforceable: 1,
		score: String(rng.float(0.55, 0.99).toFixed(2)),
		rules: rng.pick(["ignore-previous-instructions", "exfiltrate-env", "hidden-unicode-instructions", "role-override"]),
		categories: rng.pick(["override", "exfil", "obfuscation"]),
		rules_version: "2026.09.3",
		tool: rng.pick(["WebFetch", "Read", "mcp__docs__search"]),
		hook_event: "PostToolUse",
		agent_name: person.codingClient.client,
		session_id: rng.hex(12),
		subject: "",
		findings: "1",
		fingerprints: "",
		llm_checked: 0,
	};
}

/** A sequence policy that stopped a coding agent. */
function violationRow(rng, ctx, person, ts) {
	const policy = rng.pick(SEQUENCE_POLICIES);
	return {
		...collectorIdentity(ctx.tenant, person),
		event_id: rng.hex(24),
		occurred_at: iso(ts),
		origin: "coding_agent",
		client: person.codingClient.client,
		...policy,
		mode: "enforce",
		action: rng.pick(["block", "hold", "warn"]),
		enforceable: 1,
		message: `${policy.policy_name} was stopped before it ran.`,
		trigger_tool: rng.pick(["Bash", "WebFetch", "mcp__postgres__query"]),
		hook_event: "PreToolUse",
		session_id: rng.hex(12),
		agent_name: person.codingClient.client,
		matched: "2",
		matched_ids: "",
		rules_version: "2026.09.3",
	};
}

/**
 * How many whole hours before now an event happened: across the period, with
 * about one in six in the last day, so the 24-hour views always have some.
 */
const recentHours = (rng, ctx) => (rng.chance(0.15) ? rng.int(0, 23) : rng.int(0, ctx.days * 24 - 1));

/** Someone else's event, when it falls after the quiet laptop stopped reporting. */
const awake = (world, person, ts, ctx) => (isSilent(person) && ts >= ctx.now - 2 * DAY ? world.people.find((p) => p.coder === person.coder && !isSilent(p)) : person);

function enforcementData(world, ctx) {
	const rng = createRng(`${world.seed}:guard`);
	const guard = [];
	const injection = [];
	const violations = [];
	for (let i = 0; i < Math.round(420 * ctx.scale); i++) {
		const person = rng.pick(world.people);
		const ts = ctx.now - recentHours(rng, ctx) * HOUR - rng.int(0, HOUR);
		guard.push(guardRow(rng, world, ctx, awake(world, person, ts, ctx), ts));
	}
	for (let i = 0; i < Math.round(70 * ctx.scale); i++) {
		const person = rng.pick(world.people.filter((p) => p.coder));
		const ts = ctx.now - recentHours(rng, ctx) * HOUR - rng.int(0, HOUR);
		injection.push(injectionRow(rng, ctx, awake(world, person, ts, ctx), ts));
	}
	for (let i = 0; i < Math.round(45 * ctx.scale); i++) {
		const person = rng.pick(world.people.filter((p) => p.coder));
		const ts = ctx.now - recentHours(rng, ctx) * HOUR - rng.int(0, HOUR);
		violations.push(violationRow(rng, ctx, awake(world, person, ts, ctx), ts));
	}
	return { guard, injection, violations };
}

// ------------------------------------------------- vendors and directory

/**
 * The hashed print of a demo API key (spend/key-hints.ts): the same on the
 * vendor's key list and in what the collector saw on the network, so key
 * spend is attributed to the people and scripts that use the key.
 */
function keyHashes(world, keyId) {
	const hash = (part) => createHash("sha256").update(`${world.seed}:${keyId}:${part}`).digest("hex").slice(0, 16);
	return { hint_hash: hash("hint"), shape_hash: hash("shape") };
}

/** The provider each kind of script calls: notebooks and build scripts OpenAI, ad hoc shell calls Anthropic. */
const SCRIPT_PROVIDERS = { python3: "openai", node: "openai", curl: "anthropic" };

/** Which key a script on an engineer's machine uses, by process: notebooks, build scripts and CI calls. */
const SCRIPT_KEYS = { openai: { python3: "key_demo_2", node: "key_demo_3", curl: "key_demo_4" }, anthropic: { python3: "key_demo_6", node: "key_demo_6", curl: "key_demo_6" } };

function keyPrints(world, provider, process) {
	const keyId = SCRIPT_KEYS[provider]?.[process];
	if (!keyId) return "";
	const { hint_hash, shape_hash } = keyHashes(world, keyId);
	return JSON.stringify([{ provider, variable: provider === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY", hintHash: hint_hash, shapeHash: shape_hash }]);
}

/** Which API key each application calls its provider with. */
const APP_KEYS = { openai: { "support-assistant": "key_demo_1", "analytics-copilot": "key_demo_2", "sales-email-drafter": "key_demo_3", "internal-search": "key_demo_4" }, anthropic: { default: "key_demo_6" } };
const API_SOURCES = { openai: { source: "openai_costs", product: "OpenAI API" }, anthropic: { source: "anthropic_costs", product: "Anthropic API" } };

function vendorData(world, ctx, appRows) {
	const rng = createRng(`${world.seed}:vendor`);
	const costs = [];
	const seats = [];
	const keys = [];
	const base = { database_config_id: ctx.tenant, connector_id: "demo-connector" };
	// The providers' bills follow what the applications' spans cost (Costs ->
	// reconcile): a little above it, as a bill with retries, cached prompts
	// and the evaluator's calls is.
	const spend = new Map();
	for (const span of appRows) {
		const provider = span.SpanAttributes["gen_ai.provider.name"];
		if (!API_SOURCES[provider]) continue;
		const key = `${span.Timestamp.slice(0, 10)}|${provider}|${span.ServiceName}|${span.SpanAttributes["gen_ai.request.model"]}`;
		spend.set(key, (spend.get(key) || 0) + Number(span.SpanAttributes["gen_ai.usage.cost"] || 0));
	}
	const yesterday = day(dayStart(ctx.now, 1));
	for (const [key, amount] of Array.from(spend.entries()).sort(([a], [b]) => a.localeCompare(b))) {
		const [date, provider, service, model] = key.split("|");
		if (date > yesterday) continue; // today's bill has not arrived yet
		const billed = money(amount * rng.float(1.1, 1.4));
		const keyId = APP_KEYS[provider][service] || APP_KEYS[provider].default || "";
		costs.push({ ...base, ...API_SOURCES[provider], day: date, project: service, item: model, user: "", key_id: keyId, amount: billed, currency: "USD", quantity: Math.round(billed * 1000), unit: "usd" });
	}
	const otherSources = [
		{ source: "aws_bedrock", product: "Amazon Bedrock", items: ["claude-sonnet-4-5"], daily: [5, 25] },
		{ source: "aws_costs", product: "Amazon Web Services", items: ["EC2 GPU instances", "SageMaker endpoints", "S3"], daily: [80, 220] },
	];
	for (let d = ctx.days - 1; d >= 1; d--) {
		const date = day(dayStart(ctx.now, d));
		for (const src of otherSources) {
			for (const item of src.items) {
				const amount = money(rng.float(src.daily[0], src.daily[1]) / src.items.length);
				costs.push({ ...base, source: src.source, day: date, product: src.product, project: rng.pick(["support-assistant", "contract-reviewer", "analytics-copilot", "default"]), item, user: "", key_id: "", amount, currency: "USD", quantity: Math.round(amount * 1000), unit: "usd" });
			}
		}
	}
	for (const sub of world.subscriptions) {
		const holders = world.people.filter((p) => (sub.vendor === "openai" ? true : p.coder)).slice(0, sub.seats);
		for (const person of holders) {
			const idle = rng.chance(0.15);
			// One connector per vendor: seats are kept per connector and person, so a shared one would merge them.
			seats.push({ ...base, connector_id: `demo-connector-${sub.vendor}`, source: `${sub.vendor}_seats`, product: sub.name, user: person.email, display_name: person.displayName, plan: sub.plan, monthly_cost: sub.seatCost, currency: "USD", assigned_at: iso(ctx.now - rng.int(60, 400) * DAY), last_active_at: idle ? iso(ctx.now - rng.int(35, 90) * DAY) : iso(ctx.now - rng.int(0, 3) * DAY) });
		}
		// Seat charges for the month, so seats show in spend. Invoiced on the
		// 1st, as seat plans are: a month of seats dated yesterday made every
		// 24-hour view's "billed" a whole month's invoice.
		costs.push({ ...base, source: `${sub.vendor}_seats`, day: monthStartDay(ctx.now), product: sub.name, project: "", item: "seats", user: "", key_id: "", amount: sub.seatCost * holders.length, currency: "USD", quantity: holders.length, unit: "seat" });
	}
	const owners = world.people.filter((p) => p.coder);
	for (let k = 1; k <= 6; k++) {
		// key_demo_5 ("old prototype") was deleted after the internal audit found it stale and unowned (lib/compliance.js).
		if (k === 5) continue;
		const owner = owners[k % owners.length];
		keys.push({ ...base, source: k <= 4 ? "openai_costs" : "anthropic_costs", product: k <= 4 ? "OpenAI API" : "Anthropic API", key_id: `key_demo_${k}`, name: ["support-assistant prod", "analytics notebook", "sales drafter", "ci evals", "old prototype", "contract reviewer"][k - 1], hint: `...${rng.hex(4)}`, ...keyHashes(world, `key_demo_${k}`), owner_email: owner.email, owner_name: owner.displayName, project: "default", status: "active", created_at: iso(ctx.now - rng.int(30, 300) * DAY), last_used_at: iso(ctx.now - rng.int(0, 2) * DAY) });
	}
	return { costs, seats, keys };
}

function directoryData(world, ctx) {
	const rng = createRng(`${world.seed}:directory`);
	// The connector type the Entra ID sync records as the source (identity/sync.ts).
	const base = { database_config_id: ctx.tenant, connector_id: "demo-directory", source: "entra_id" };
	const people = [];
	const devices = [];
	const userMap = [];
	for (const p of world.people) {
		const externalId = `00000000-demo-${String(p.index).padStart(4, "0")}`;
		people.push({ ...base, external_id: externalId, upn: p.email, email: p.email, account_name: p.userName, display_name: p.displayName, department: p.department, job_title: p.jobTitle, manager_name: p.managerName || "", office: rng.pick(["London", "Leeds", "Remote"]), employee_id: `NW${String(1000 + p.index)}`, enabled: 1 });
		const risk = rng.weighted([["low", 7], ["medium", 2], ["high", 1]]);
		devices.push({ ...base, external_id: `dev-${externalId}`, host_key: p.hostName.toLowerCase(), host_name: p.hostName, serial: `C02DEMO${String(p.index).padStart(4, "0")}`, os: p.osType === "darwin" ? "macOS" : "Windows", os_version: p.osType === "darwin" ? "15.6" : "11 24H2", primary_user: p.email, last_user: p.email, last_seen: iso(ctx.now - rng.int(0, 20) * HOUR), compliance: risk === "high" ? "noncompliant" : "compliant", health: "healthy", risk_level: risk, risk_score: risk === "high" ? 78 : risk === "medium" ? 45 : 12, open_alerts: risk === "high" ? rng.int(1, 4) : 0, critical_vulns: risk === "high" ? 1 : 0, severe_vulns: rng.int(0, 3), apps: "" });
		userMap.push({ database_config_id: ctx.tenant, user_name: p.userName, connector_id: "demo-directory", external_id: externalId, upn: p.email, display_name: p.displayName, department: p.department, job_title: p.jobTitle, manager_name: p.managerName || "", match_method: "account_name" });
	}
	return { people, devices, userMap };
}

// ----------------------------------------------------------- agents list

/**
 * The agent key the app's materializer gives an agent (lib/platform/agents/
 * agent-key.ts computeAgentKey), so the seeded rows are the ones it keeps
 * updating rather than a second copy of every agent.
 */
function agentKey(cluster, environment, service) {
	return createHash("sha1").update(`${cluster || "default"}|${environment}|${service}`).digest("hex").slice(0, 16);
}

function agentsSummary(world, ctx, appRows, codingSpans) {
	const rows = [];
	for (const app of world.applications) {
		const recent = appRows.filter((r) => r.ServiceName === app.service && Date.parse(r.Timestamp) > ctx.now - DAY);
		const models = app.models.map(([m]) => m);
		rows.push({
			agent_key: agentKey("northwind-prod", "production", app.service),
			service_name: app.service,
			environment: "production",
			cluster_id: "northwind-prod",
			source: "sdk",
			primary_model: models[0],
			models,
			providers: Array.from(new Set(models.map((m) => world.models[m].provider))),
			tool_names: app.service === "internal-search" ? ["vector_search", "fetch_document"] : app.service === "analytics-copilot" ? ["run_sql", "plot_chart"] : [],
			tool_count: app.service === "internal-search" || app.service === "analytics-copilot" ? 2 : 0,
			request_count_24h: recent.length,
			sdk_version: "1.36.0",
			sdk_language: app.language,
			instrumentation_status: "instrumented",
			first_seen: iso(ctx.now - ctx.days * DAY),
			last_seen: iso(ctx.now - 5 * 60 * 1000),
			updated_at: iso(ctx.now),
		});
	}
	for (const client of world.codingClients) {
		const sessions = codingSpans.filter((s) => s.SpanName === "coding_agent.session" && s.ServiceName === client.client && Date.parse(s.Timestamp) > ctx.now - DAY);
		if (!sessions.length) continue;
		// As the materializer writes a coding agent (agents/materialize.ts): source
		// "coding", keyed and named by the client. As "sdk" rows the inventory took
		// each one for a new traced agent and the scan alerted on all four after
		// every reset.
		rows.push({
			agent_key: agentKey("coding", "default", client.client),
			service_name: client.client,
			environment: "default",
			cluster_id: "coding",
			source: "coding",
			primary_model: client.models[0],
			models: client.models,
			providers: [client.vendor],
			tool_names: ["Read", "Edit", "Bash", "Grep"],
			tool_count: 4,
			request_count_24h: sessions.length,
			instrumentation_status: "instrumented",
			coding_agent_vendor: client.client,
			coding_session_count_24h: sessions.length,
			coding_cost_usd_24h: money(sessions.reduce((sum, s) => sum + Number(s.SpanAttributes["coding_agent.session.cost_usd"] || 0), 0)),
			coding_active_users_24h: new Set(sessions.map((s) => s.SpanAttributes["gen_ai.user.name"])).size,
			first_seen: iso(ctx.now - ctx.days * DAY),
			last_seen: iso(ctx.now - 10 * 60 * 1000),
			updated_at: iso(ctx.now),
		});
	}
	return rows;
}

function priceRows(world) {
	return Object.entries(world.models).map(([model, p]) => ({
		provider: p.provider,
		model_id: model,
		display_name: model,
		model_type: model.startsWith("text-embedding") ? "embedding" : "chat",
		context_window: 128000,
		input_price_per_m_token: p.input,
		output_price_per_m_token: p.output,
		is_default: false,
		created_by_user_id: "demo-seed",
	}));
}

/**
 * Every ClickHouse row for the demo.
 *
 * @param world   buildWorld()
 * @param options { now: ms, days: number, tenant: databaseConfigId, scale?: number, projectId?: string }
 */
function generateTelemetry(world, { now, days = 28, tenant, scale = 1, projectId = "" }) {
	if (!tenant) throw new Error("generateTelemetry needs the demo database config id");
	const ctx = { now, days, tenant, scale };
	const appRows = applicationSpans(world, ctx);
	const coding = codingAgentData(world, ctx);
	const collector = collectorData(world, ctx);
	const enforcement = enforcementData(world, ctx);
	const vendor = vendorData(world, ctx, appRows);
	const directory = directoryData(world, ctx);
	const evaluations = evaluationRows(world, ctx, appRows);
	// SHIELD: added after the rows above are built, so none of them moves.
	const checkIns = checkInSpans(world, ctx);
	// SHIELD: Microsoft 365 Copilot (m365-copilot.js), on its own random stream.
	const m365 = m365CopilotRows(world, ctx);
	return {
		otel_traces: [...appRows, ...checkIns.spans, ...coding.spans],
		shield360_evaluation: evaluations.rows,
		shield360_evaluation_coverage: [...evaluations.coverage, ...checkIns.coverage],
		shield360_inspection_findings: inspectionRows(world, ctx, appRows),
		shield360_agent_tool_calls: toolCallRows(world, ctx),
		shield360_agents_summary: agentsSummary(world, ctx, appRows, coding.spans),
		shield360_ai_code_provenance: coding.provenance,
		shield360_ai_code_rework: coding.rework,
		shield360_ai_code_findings: coding.findings,
		// Read for the current project (ai-code/settings.ts), so it names the demo project.
		shield360_ai_code_settings: [{ database_config_id: tenant, project_id: projectId, hourly_rate: 95, minutes_per_line: 1.5, window_days: 30 }],
		shield360_collector_usage: collector.usage,
		shield360_collector_output_sessions: coding.outputSessions,
		shield360_collector_app_activity: collector.appActivity,
		shield360_collector_site_activity: collector.siteActivity,
		shield360_collector_app_spans: collector.appSpans,
		shield360_collector_machine_states: collector.machineStates,
		shield360_collector_browsing_visits: collector.browsing,
		shield360_collector_network_observations: collector.network,
		shield360_collector_heartbeats: collector.heartbeats,
		shield360_guard_events: enforcement.guard,
		shield360_injection_events: enforcement.injection,
		shield360_policy_violations: enforcement.violations,
		shield360_vendor_costs_v2: [...vendor.costs, ...m365.costs],
		shield360_vendor_seats: [...vendor.seats, ...m365.seats],
		shield360_m365_copilot_activity: m365.activity,
		shield360_m365_copilot_interactions: m365.interactions,
		shield360_vendor_keys: vendor.keys,
		shield360_directory_people: directory.people,
		shield360_directory_devices: directory.devices,
		shield360_directory_user_map: directory.userMap,
	};
}

module.exports = {
	generateTelemetry,
	priceRows,
	dayStart,
	agentKey,
	DAY,
	HOUR,
	// The row builders, shared with the live trickle (live.js).
	WORK_HOURS,
	ALL_HOURS,
	EVALUATED_SERVICES,
	collectorIdentity,
	isSilent,
	applicationSpan,
	modelCheckIns,
	MODEL_CHECK_IN_MS,
	evaluationRow,
	coverageRow,
	INSPECTED_SERVICES,
	inspectionFinding,
	GATEWAY_AGENTS,
	toolCallRow,
	codingSession,
	usageRow,
	desktopUsageRow,
	appActivityRow,
	siteRows,
	heartbeatRow,
	guardRow,
	injectionRow,
	violationRow,
};
