/** @jest-environment node */
// SHIELD: demo — the synthetic data generator (scripts/demo). Pure functions:
// no database is touched here.
const { buildWorld } = require("../../../scripts/demo/lib/world");
const { generateTelemetry, priceRows } = require("../../../scripts/demo/lib/telemetry");
const { buildRecords, assertIdsAreDemo, resetRecords, DEMO_TABLES } = require("../../../scripts/demo/lib/postgres");
const { demoIds, validateIds } = require("../../../scripts/demo/seed");

const NOW = Date.UTC(2026, 9, 9, 15, 30);
const TENANT = "demo_cfg_northwind";
const timestampsOf = (row: Record<string, unknown>) =>
	Object.entries(row)
		.filter(([key, value]) => typeof value === "string" && /(^Timestamp$|_at$|^timestamp$|first_seen|last_seen)/.test(key) && /^\d{4}-\d{2}-\d{2}T/.test(value as string))
		.map(([, value]) => Date.parse(value as string));

describe("demo seed data", () => {
	const world = buildWorld("northwind");
	const telemetry = generateTelemetry(world, { now: NOW, days: 28, tenant: TENANT });

	it("is reproducible: the same seed and time give the same rows", () => {
		const again = generateTelemetry(buildWorld("northwind"), { now: NOW, days: 28, tenant: TENANT });
		expect(JSON.stringify(again)).toEqual(JSON.stringify(telemetry));
		const other = generateTelemetry(buildWorld("another-seed"), { now: NOW, days: 28, tenant: TENANT });
		expect(JSON.stringify(other)).not.toEqual(JSON.stringify(telemetry));
	});

	it("reaches unapproved models from where they are served: a coding agent or the proxy, by a developer", () => {
		const outside = telemetry.shield360_guard_events.filter((r: Record<string, any>) => r.guard_name === "approved-models");
		expect(outside.length).toBeGreaterThan(0);
		const developers = new Set(world.people.filter((p: { coder: boolean }) => p.coder).map((p: { userName: string }) => p.userName));
		for (const row of outside) {
			expect(["coding_agent", "proxy"]).toContain(row.source);
			expect(["chatgpt.com", "claude.ai", "gemini.google.com", "proxy"]).not.toContain(row.client);
			expect(row.host_name).not.toMatch(/^browser:/);
			expect(developers.has(row.user_name)).toBe(true);
		}
		const routes = new Set(outside.filter((r: Record<string, any>) => r.source === "proxy").map((r: Record<string, any>) => `${r.client} ${r.model}`));
		expect(Array.from(routes).sort()).toEqual(["internal-search llama-3.3-70b", "openrouter deepseek-chat", "python3 grok-4"]);
	});

	it("keeps pilots and niche tools to the people who plausibly use them", () => {
		const users = (rows: Record<string, any>[], field: string, name: string) => new Set(rows.filter((r) => r[field] === name).map((r) => r.user_name));
		const department = (userName: string) => world.people.find((p: { userName: string }) => p.userName === userName).department;
		const perplexity = new Set([
			...Array.from(users(telemetry.shield360_collector_site_activity, "service", "perplexity")),
			...Array.from(users(telemetry.shield360_collector_app_activity, "app_name", "Perplexity")),
		]);
		expect(perplexity.size).toBeGreaterThan(0);
		for (const user of Array.from(perplexity)) expect(department(user)).toBe("Marketing");
		expect(users(telemetry.shield360_collector_app_activity, "app_name", "Granola").size).toBeLessThanOrEqual(2);
		const lechat = users(telemetry.shield360_collector_site_activity, "service", "lechat");
		expect(lechat.size).toBeGreaterThan(0);
		expect(lechat.size).toBeLessThanOrEqual(9);
	});

	it("follows the clock: every timestamp is in the window before now, and recent days have activity", () => {
		const oldest = NOW - 29 * 86400000;
		for (const [table, rows] of Object.entries(telemetry) as [string, Record<string, unknown>[]][]) {
			for (const row of rows) {
				for (const ts of timestampsOf(row)) {
					if (table === "shield360_vendor_seats" || table === "shield360_vendor_keys" || table === "shield360_collector_network_observations") continue;
					expect([table, ts <= NOW && ts >= oldest]).toEqual([table, true]);
				}
			}
		}
		const lastDay = telemetry.otel_traces.filter((r: any) => Date.parse(r.Timestamp) > NOW - 86400000);
		expect(lastDay.length).toBeGreaterThan(100);
	});

	it("shifts with now, so charts always show recent activity", () => {
		const later = generateTelemetry(world, { now: NOW + 7 * 86400000, days: 28, tenant: TENANT });
		const newest = Math.max(...later.otel_traces.map((r: any) => Date.parse(r.Timestamp)));
		expect(newest).toBeGreaterThan(NOW + 6 * 86400000);
	});

	it("scopes every collector, vendor, directory and ai-code row to the demo data source", () => {
		for (const [table, rows] of Object.entries(telemetry) as [string, Record<string, unknown>[]][]) {
			// The tenant database itself scopes these: they have no config column.
			if (table === "otel_traces" || table === "shield360_agents_summary" || table === "shield360_evaluation" || table === "shield360_evaluation_coverage") continue;
			expect([table, rows.every((r) => r.database_config_id === TENANT)]).toEqual([table, true]);
		}
		expect(() => generateTelemetry(world, { now: NOW })).toThrow();
	});

	it("fills what the screens read", () => {
		const names = new Set(telemetry.otel_traces.map((r: any) => r.SpanName));
		for (const span of ["coding_agent.session", "coding_agent.llm.turn", "coding_agent.tool.call", "coding_agent.edit.decision", "coding_agent.git.commit"]) {
			expect(names.has(span)).toBe(true);
		}
		const session = telemetry.otel_traces.find((r: any) => r.SpanName === "coding_agent.session");
		// The compliance view reads the session id from the resource, the coding-agents view from the span.
		expect(session.ResourceAttributes["coding_agent.session.id"]).toBe(session.SpanAttributes["coding_agent.session.id"]);
		const llm = telemetry.otel_traces.find((r: any) => r.SpanName.startsWith("chat "));
		expect(Number(llm.SpanAttributes["gen_ai.usage.cost"])).toBeGreaterThan(0);
		expect(llm.SpanAttributes["coding_agent.session.id"]).toBeUndefined();
		for (const table of ["shield360_collector_usage", "shield360_guard_events", "shield360_vendor_costs_v2", "shield360_ai_code_provenance", "shield360_directory_user_map", "shield360_collector_heartbeats"]) {
			expect([table, telemetry[table].length > 0]).toEqual([table, true]);
		}
		// Departments join on user name.
		const mapped = new Set(telemetry.shield360_directory_user_map.map((r: any) => r.user_name));
		expect(telemetry.shield360_collector_usage.every((r: any) => mapped.has(r.user_name))).toBe(true);
		expect(priceRows(world).every((r: any) => r.input_price_per_m_token >= 0)).toBe(true);
	});

	it("keys agents as the app's materializer does, so it keeps the seeded rows rather than adding copies", () => {
		const { computeAgentKey, codingAgentKey } = require("@/lib/platform/agents/agent-key");
		const { agentKey } = require("../../../scripts/demo/lib/telemetry");
		for (const app of world.applications) expect(agentKey("northwind-prod", "production", app.service)).toBe(computeAgentKey("northwind-prod", "production", app.service));
		for (const client of world.codingClients) expect(agentKey("coding", "default", client.client)).toBe(codingAgentKey(client.client));
		const keys = new Set(telemetry.shield360_agents_summary.map((r: any) => r.agent_key));
		expect(Array.from(keys).every((k) => /^[0-9a-f]{16}$/.test(k as string))).toBe(true);
	});

	it("reaches ClickHouse as the app does: a host with its scheme keeps it, a bare host is plain HTTP", () => {
		const { adminURL } = require("../../../scripts/demo/lib/clickhouse");
		const { adminURL: appURL } = require("@/lib/tenancy/clickhouse-admin");
		const cases = [
			{ host: "https://abc.us-east-2.aws.clickhouse.cloud", port: "8443" },
			{ host: "clickhouse", port: "8123" },
			{ host: "HTTP://clickhouse/", port: "8123" },
		];
		for (const c of cases) expect(adminURL(c)).toBe(appURL(c));
		expect(adminURL(cases[0])).toBe("https://abc.us-east-2.aws.clickhouse.cloud:8443");
	});

	it("creates the tables the app makes on first write with the app's own definition", () => {
		const { LAZY_TABLES } = require("../../../scripts/demo/lib/clickhouse");
		// Read from the source: importing the module pulls in the ClickHouse client.
		const { readFileSync } = require("fs");
		const { join } = require("path");
		const source = readFileSync(join(__dirname, "../../lib/platform/connectors/inspection/findings.ts"), "utf8");
		const template = source.match(/INSPECTION_FINDINGS_DDL = `([\s\S]*?)`;/)![1];
		const ddl = template.replace(/\$\{INSPECTION_FINDINGS_TABLE\}/g, "shield360_inspection_findings").replace(/\$\{TENANT_COLUMN\}/g, "database_config_id");
		const squash = (sql: string) => sql.replace(/\s+/g, " ").trim();
		expect(squash(LAZY_TABLES.shield360_inspection_findings)).toBe(squash(ddl));
		expect(telemetry.shield360_inspection_findings.length).toBeGreaterThan(0);
		expect(telemetry.shield360_inspection_findings.every((r: any) => r.excerpt === "")).toBe(true);
	});

	it("gives every machine activity and keeps the quiet laptop quiet", () => {
		const { isSilent } = require("../../../scripts/demo/lib/telemetry");
		const lastDay = (r: any) => Date.parse(r.timestamp) > NOW - 2 * 86400000;
		const active = new Set(telemetry.shield360_collector_usage.filter(lastDay).map((r: any) => r.host_name));
		for (const p of world.people) expect([p.hostName, active.has(p.hostName)]).toEqual([p.hostName, !isSilent(p)]);
		// Collector rows carry the enrolled device's id, which the fleet joins on.
		const records = buildRecords(world, demoIds({}), NOW);
		const deviceIds = new Set(records.devices.map((d: any) => d.id));
		expect(telemetry.shield360_collector_heartbeats.every((r: any) => deviceIds.has(r.collector_id))).toBe(true);
		expect(records.devices.filter((d: any) => d.kind === "machine")).toHaveLength(world.people.length);
		expect(records.devices.filter((d: any) => d.kind === "browser").every((d: any) => /^browser:[A-Za-z0-9-]{1,64}$/.test(d.hostname) && d.collectorVersion.startsWith("extension/"))).toBe(true);
		const extension = telemetry.shield360_guard_events.filter((r: any) => r.source === "extension");
		expect(extension.length).toBeGreaterThan(0);
		expect(extension.every((r: any) => r.host_name.startsWith("browser:") && deviceIds.has(r.collector_id))).toBe(true);
		// Directory devices line up with the enrolled computers.
		expect(new Set(telemetry.shield360_directory_devices.map((d: any) => d.host_name))).toEqual(new Set(records.devices.filter((d: any) => d.kind === "machine").map((d: any) => d.hostname)));
	});

	it("bills the API providers a little above what the applications' spans cost", () => {
		const spanCost: Record<string, number> = {};
		for (const s of telemetry.otel_traces) {
			const provider = s.SpanAttributes["gen_ai.provider.name"];
			if (provider === "openai" || provider === "anthropic") spanCost[provider] = (spanCost[provider] || 0) + Number(s.SpanAttributes["gen_ai.usage.cost"] || 0);
		}
		for (const [provider, source] of [["openai", "openai_costs"], ["anthropic", "anthropic_costs"]]) {
			const billed = telemetry.shield360_vendor_costs_v2.filter((r: any) => r.source === source).reduce((n: number, r: any) => n + r.amount, 0);
			expect([provider, billed / spanCost[provider] > 1 && billed / spanCost[provider] < 1.5]).toEqual([provider, true]);
		}
		// One connector per seat vendor, so no vendor's seats replace another's.
		const seatConnectors = new Set(telemetry.shield360_vendor_seats.map((r: any) => r.connector_id));
		// SHIELD: plus Microsoft 365 Copilot's own connector (m365-copilot.js).
		expect(seatConnectors.size).toBe(world.subscriptions.length + 1);
	});

	it("reads as a customer's would: alerts delivered, observed risks owned, no orphan inventory rows, today on every working machine", () => {
		// SHIELD: demo polish, second pass.
		const ids = demoIds({});
		const records = buildRecords(world, ids, NOW);
		// Each seeded alert was notified once, to a seeded channel, and sent.
		const channels = new Set(records.alertChannels.map((c: any) => c.id));
		expect(records.alertDeliveries).toHaveLength(records.alerts.length);
		for (const d of records.alertDeliveries) {
			expect(d).toEqual(expect.objectContaining({ status: "sent", organisationId: ids.organisationId }));
			expect(channels.has(d.channelId)).toBe(true);
		}
		// Observed risks are entered under the scan's keys, each with an owner.
		const observed = records.risks.filter((r: any) => r.autoKey);
		expect(observed.length).toBeGreaterThan(10);
		expect(new Set(observed.map((r: any) => r.autoKey)).size).toBe(observed.length);
		for (const r of observed) {
			expect(r.owner).toMatch(/\S/);
			expect(r.autoKey.startsWith(`${r.source}:`)).toBe(true);
		}
		// Exactly the keys the hourly risk scan raises on this data — found by running its
		// reads (risk/signals.ts, the inventory) and rules (risk/rules.ts deriveRisks) against
		// the seeded telemetry in ClickHouse — so none is left open without evidence, and none
		// the scan raises arrives without an owner. Change both together.
		expect(observed.map((r: any) => r.autoKey).sort()).toEqual(
			[
				...["claude-code", "codex", "copilot", "cursor"].map((t) => `agent_sequence:${t}`),
				...["claude-code", "codex", "copilot", "cursor"].map((t) => `prompt_injection:${t}`),
				"rejected_in_use:tool:v0",
				...["chatgpt.com", "claude-code", "claude.ai", "codex", "copilot", "cursor", "gemini.google.com", "proxy"].map((t) => `sensitive_data:${t}`),
				...["grammarlydesktop", "granola", "lechat", "ollama"].map((t) => `shadow_ai:tool:${t}`),
				...["deepseek-chat", "grok-4", "llama-3.3-70b"].map((m) => `unapproved_model:${m}`),
				...["demo_agent_analyst", "demo_agent_release", "demo_agent_triage"].map((a) => `unused_access:gateway:${a}`),
			].sort()
		);
		// No inventory record under a coding agent's materializer key: it matched nothing and listed as a hex id.
		expect(records.inventory.filter((r: any) => r.assetKey.startsWith("otel:")).length).toBe(world.applications.length);
		// Every machine but the quiet laptop has an app in the foreground in the last six hours.
		const recent = new Set(telemetry.shield360_collector_app_activity.filter((r: any) => Date.parse(r.timestamp) >= NOW - 6 * 3600_000).map((r: any) => r.user_name));
		for (const person of world.people) if (person.index !== 17) expect(recent.has(person.userName)).toBe(true);
	});

	it("evaluates as spans arrive, and records what became of each span the coverage panel counts", () => {
		const evaluations = telemetry.shield360_evaluation as any[];
		const coverage = telemetry.shield360_evaluation_coverage as any[];
		expect(evaluations.length).toBeGreaterThan(0);
		expect(evaluations.every((r) => r.meta.source === "in_flight")).toBe(true);
		const evaluated = coverage.filter((r) => r.outcome === "evaluated");
		expect(evaluated.map((r) => r.span_id).sort()).toEqual(evaluations.map((r) => r.span_id).sort());
		expect(coverage.some((r) => r.outcome === "skipped")).toBe(true);
		expect(coverage.every((r) => /^[0-9a-f]{16}$/.test(r.span_id) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(r.created_at))).toBe(true);
	});

	it("writes the values the product writes, so screens show labels rather than keys", () => {
		// SHIELD: demo polish. The gateway records call_tool (Access not used
		// matches on it); the injection detector's categories and sources are
		// the keys the Prompt injection page labels, and it only blocks or warns.
		const m = require("@/constants/messages/en");
		expect(new Set(telemetry.shield360_agent_tool_calls.map((r: any) => r.method))).toEqual(new Set(["call_tool"]));
		for (const row of telemetry.shield360_injection_events as any[]) {
			for (const category of String(row.categories).split(",")) expect(m.INJECTION_CATEGORY_LABELS).toHaveProperty(category);
			expect(m.INJECTION_SOURCE_LABELS).toHaveProperty(row.source);
			expect(["block", "warn"]).toContain(row.action);
		}
	});

	it("is clearly fictional: reserved domains only", () => {
		for (const person of world.people) expect(person.email.endsWith("@northwind-demo.example")).toBe(true);
		const text = JSON.stringify(telemetry);
		const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
		expect(emails.every((e) => e.endsWith(".example"))).toBe(true);
		expect(world.company.name).toBe("Northwind Demo Co");
	});

	it("builds the Postgres records against the demo ids only", () => {
		const ids = demoIds({});
		validateIds(ids);
		const records = buildRecords(world, ids, NOW);
		for (const list of [records.devices, records.inventory, records.risks, records.subscriptions, records.toolResources, records.agents]) {
			expect(list.every((r: any) => r.databaseConfigId === ids.databaseConfigId)).toBe(true);
		}
		for (const list of [records.alerts, records.findings, records.budgets, records.audit]) {
			expect(list.every((r: any) => r.organisationId === ids.organisationId)).toBe(true);
		}
		// Credentials nobody holds: no device or agent token can be presented.
		expect(new Set(records.devices.map((d: any) => d.tokenHash)).size).toBe(records.devices.length);
		expect(ids.userEmail.endsWith(".invalid")).toBe(true);
		expect(() => validateIds({ ...ids, organisationId: "x'; DROP" })).toThrow();
	});
});

// The seeder deletes every record in the demo organisation before refilling
// it, so it must never mistake somebody else's organisation for the demo.
describe("which organization the seeder may reset", () => {
	const ids = demoIds({});
	const demoUser = { id: ids.userId, email: ids.userEmail };
	const fakePrisma = (over: { org?: unknown; user?: unknown; bySlug?: unknown; memberships?: unknown[] } = {}) => ({
		organisation: {
			findUnique: async ({ where }: { where: { id?: string; slug?: string } }) => (where.slug ? over.bySlug ?? null : over.org ?? null),
		},
		user: { findUnique: async () => ("user" in over ? over.user : demoUser) },
		organisationUser: { findMany: async () => over.memberships ?? [] },
		project: { findUnique: async () => null },
		databaseConfig: { findUnique: async () => null },
	});

	it("uses an organization-specific slug by default, or the configured one", () => {
		expect(ids.organisationSlug).toMatch(/^northwind-demo-[0-9a-f]{10}$/);
		expect(demoIds({ SHIELD360_DEMO_ORGANISATION_ID: "demo_org_other1" }).organisationSlug).not.toBe(ids.organisationSlug);
		expect(demoIds({ SHIELD360_DEMO_ORGANISATION_SLUG: "acme-demo" }).organisationSlug).toBe("acme-demo");
		expect(() => validateIds({ ...ids, organisationSlug: "Bad Slug!" })).toThrow();
	});

	it("resets the organization the demo user created", async () => {
		await expect(assertIdsAreDemo(fakePrisma({ org: { id: ids.organisationId, slug: "northwind-demo", createdByUserId: ids.userId } }), ids)).resolves.toEqual(
			expect.objectContaining({ configExists: false })
		);
	});

	it("refuses an organization somebody else created, whatever its slug", async () => {
		const customer = { id: ids.organisationId, slug: "northwind-demo", createdByUserId: "real-customer-1" };
		await expect(assertIdsAreDemo(fakePrisma({ org: customer }), ids)).rejects.toThrow(/not created by the demo user/);
		await expect(assertIdsAreDemo(fakePrisma({ org: { ...customer, slug: ids.organisationSlug } }), ids)).rejects.toThrow(/not created by the demo user/);
	});

	it("refuses when the demo user id belongs to somebody real", async () => {
		await expect(assertIdsAreDemo(fakePrisma({ user: { id: ids.userId, email: "someone@customer.example" } }), ids)).rejects.toThrow(/not the demo user/);
	});

	it("says so clearly when the slug it would create is already taken", async () => {
		await expect(assertIdsAreDemo(fakePrisma({ bySlug: { id: "squatter-org-1" } }), ids)).rejects.toThrow(/SHIELD360_DEMO_ORGANISATION_SLUG/);
	});

	it("still refuses while the demo user belongs to another organization", async () => {
		const org = { id: ids.organisationId, createdByUserId: ids.userId };
		await expect(assertIdsAreDemo(fakePrisma({ org, memberships: [{ organisationId: "attacker-org-1" }] }), ids)).rejects.toThrow(/another organization/);
	});
});

// The audit log is append-only (a trigger refuses DELETE unless the
// transaction set shield360.audit_purge). A reset that deleted audit events
// without that switch failed every night once the demo had any.
describe("the nightly reset", () => {
	const ids = demoIds({});
	const records = buildRecords(buildWorld("northwind"), ids, NOW);

	/** A Prisma stand-in that logs every call, and whose root client refuses audit deletes as the trigger would. */
	function recordingPrisma() {
		const calls: string[] = [];
		const model = (kind: string, name: string) =>
			new Proxy(
				{},
				{
					get: (_target, method: string) => async () => {
						calls.push(`${kind}:${name}.${method}`);
						if (kind === "root" && name === "auditEvent" && method === "deleteMany") throw new Error("audit_events is append-only");
						return { count: 0 };
					},
				}
			);
		const client = (kind: string): any =>
			new Proxy(
				{},
				{
					get: (_target, prop: string) => {
						if (prop === "$queryRawUnsafe") return async (sql: string) => calls.push(`${kind}:sql ${sql}`);
						if (prop === "$transaction")
							return async (work: unknown) => {
								// A batch ($transaction([...])) cannot set the switch before its deletes.
								if (typeof work !== "function") throw new Error("expected an interactive transaction");
								calls.push("root:begin");
								const result = await (work as (tx: unknown) => Promise<unknown>)(client("tx"));
								calls.push("root:commit");
								return result;
							};
						return model(kind, prop);
					},
				}
			);
		return { prisma: client("root"), calls };
	}

	it("purges the demo's audit events only inside a transaction that set the sanctioned switch", async () => {
		const { prisma, calls } = recordingPrisma();
		await resetRecords(prisma, ids, records);
		const purge = calls.indexOf("tx:sql SELECT set_config('shield360.audit_purge', 'on', true)");
		expect(purge).toBeGreaterThan(calls.indexOf("root:begin"));
		expect(calls.indexOf("tx:auditEvent.deleteMany")).toBeGreaterThan(purge);
		expect(calls.filter((c) => c.endsWith("auditEvent.deleteMany"))).toEqual(["tx:auditEvent.deleteMany"]);
		// Deletes and creates alike run on the transaction, never the root client.
		expect(calls.filter((c) => c.startsWith("root:") && c !== "root:begin" && c !== "root:commit")).toEqual([]);
	});

	it("records the vendor billing connectors the bills come from, which the scheduler never syncs", () => {
		const { isSpendConnectorType } = require("@/lib/platform/connectors/spend/descriptors");
		const telemetry = generateTelemetry(buildWorld("northwind"), { now: NOW, days: 28, tenant: TENANT });
		const sources = new Set(telemetry.shield360_vendor_costs_v2.map((r: Record<string, string>) => r.source));
		expect(records.connectors.length).toBeGreaterThanOrEqual(3);
		for (const c of records.connectors) {
			expect(c.id).toMatch(/^spend:[A-Za-z0-9-]{1,64}$/);
			expect(c.category).toBe("spend");
			expect(isSpendConnectorType(c.type)).toBe(true);
			expect(sources.has(c.type)).toBe(true);
			expect(c.projectId).toBe(ids.projectId);
			// runDueSyncs skips disabled connectors: no sync without credentials, no rewritten bills.
			expect(c.status).toBe("disabled");
			expect(c.secretRef).toBeNull();
		}
		// Only those are cleared at reset, never the data source's own connector.
		const table = DEMO_TABLES.find((t: { model: string }) => t.model === "connectorInstance");
		expect(table.where(ids)).toEqual({ organisationId: ids.organisationId, projectId: ids.projectId, category: "spend" });
	});

	it("restarts the inventory lifecycle, so the seed's own scan baselines it without alerts", () => {
		expect(DEMO_TABLES.map((t: { model: string }) => t.model)).toContain("aiInventoryObservation");
	});

	it("records an accepted risk with a rationale and an expiry, so the risk scan does not reopen it", () => {
		const { lapsedAcceptances } = require("@/lib/platform/governance/risk/plan");
		const accepted = records.risks.filter((r: Record<string, any>) => r.status === "accepted");
		expect(accepted.length).toBeGreaterThan(0);
		for (const risk of accepted) {
			expect(risk.acceptanceRationale).not.toBe("");
			expect(risk.acceptanceExpiresAt.getTime()).toBeGreaterThan(NOW + 30 * 24 * 3600_000);
		}
		// Nothing lapses through the day after a reset, however much the trickle adds.
		expect(lapsedAcceptances(records.risks, new Date(NOW + 2 * 24 * 3600_000))).toEqual([]);
	});

	it("clears every listed table, children first, before recreating anything", async () => {
		const { prisma, calls } = recordingPrisma();
		await resetRecords(prisma, ids, records);
		const deletes = calls.filter((c) => c.endsWith(".deleteMany")).map((c) => c.slice("tx:".length, -".deleteMany".length));
		expect(deletes).toEqual(["auditEvent", ...DEMO_TABLES.map((t: { model: string }) => t.model)]);
		const lastDelete = calls.lastIndexOf(`tx:${DEMO_TABLES[DEMO_TABLES.length - 1].model}.deleteMany`);
		expect(calls.findIndex((c) => /\.create(Many)?$/.test(c))).toBeGreaterThan(lastDelete);
		const at = (name: string) => DEMO_TABLES.findIndex((t: { model: string }) => t.model === name);
		expect(at("subscriptionSeat")).toBeLessThan(at("subscription"));
		expect(at("agentGrant")).toBeLessThan(at("agentIdentity"));
	});

	it("scopes every delete to the demo organization or its data source, and names real models", () => {
		const { Prisma } = require("@prisma/client");
		const models = new Set(Object.values(Prisma.ModelName as Record<string, string>).map((m) => m[0].toLowerCase() + m.slice(1)));
		for (const table of DEMO_TABLES) {
			expect([table.model, models.has(table.model)]).toEqual([table.model, true]);
			const where = JSON.stringify(table.where(ids));
			expect([table.model, where.includes(ids.organisationId) || where.includes(ids.databaseConfigId)]).toEqual([table.model, true]);
		}
	});

	it("never deletes audit events anywhere else in the seeder", () => {
		const { readFileSync, readdirSync } = require("fs");
		const { join } = require("path");
		const dir = join(__dirname, "../../../scripts/demo");
		const files: string[] = [join(dir, "seed.js"), ...readdirSync(join(dir, "lib")).map((f: string) => join(dir, "lib", f))];
		const hits = files.flatMap((f) => (readFileSync(f, "utf8").match(/auditEvent\.deleteMany\(/g) || []).map(() => f.split("/").pop()));
		expect(hits).toEqual(["postgres.js"]);
		expect(readFileSync(join(dir, "lib/postgres.js"), "utf8")).toMatch(/set_config\('shield360\.audit_purge', 'on', true\)"\);\s*\n\s*await tx\.auditEvent\.deleteMany/);
	});
});

// SHIELD: AI account identity — personal Claude Max and ChatGPT Plus beside the company's Team and Business accounts.
describe("demo AI accounts", () => {
	const ids = demoIds({});
	const world = buildWorld("northwind");
	const records = buildRecords(world, ids, NOW);
	const { identities, settings } = records.aiAccounts;
	const { classifyAccount, emptyCompanyFacts } = require("@/lib/platform/ai-accounts/classify");

	it("is reproducible and scoped to the demo's own data source and organization", () => {
		expect(buildRecords(world, ids, NOW).aiAccounts).toEqual(records.aiAccounts);
		expect(identities.every((r: any) => r.databaseConfigId === ids.databaseConfigId && r.id.startsWith("demo_ai_account_"))).toBe(true);
		expect(settings.organisationId).toBe(ids.organisationId);
	});

	it("shows personal Claude Max, ChatGPT Plus and Cursor Pro accounts, the company's own, and another organization's", () => {
		const seen = new Set(identities.map((r: any) => `${r.tool}:${r.accountKind}:${r.planTier}`));
		for (const k of ["claude-code:personal:claude_max", "codex:personal:plus", "cursor:personal:pro", "claude-code:company:claude_team", "codex:company:team", "cursor:company:business", "claude-code:other_org:claude_team"]) {
			expect(seen.has(k)).toBe(true);
		}
	});

	it("classifies each reading as the app would, against the demo's approved organizations", () => {
		const facts = {
			...emptyCompanyFacts(),
			anthropicOrgIds: new Set(settings.anthropicOrgIds),
			chatgptWorkspaceIds: new Set(settings.chatgptWorkspaceIds),
			cursorTeamIds: new Set(settings.cursorTeamIds),
			emailDomains: new Set(settings.emailDomains),
		};
		for (const r of identities.filter((x: any) => x.tool !== "copilot")) {
			const got = classifyAccount({ tool: r.tool, authMode: r.authMode, plan: r.planTier, orgId: r.vendorOrgId, emailDomain: r.emailDomain, login: "", keyHintHashes: [] }, facts);
			expect([r.id, got.kind]).toEqual([r.id, r.accountKind]);
		}
	});

	it("keeps nothing that could be revealed, uses reserved domains, and masks every personal identifier", () => {
		expect(identities.every((r: any) => r.identifierFull === null)).toBe(true);
		expect(identities.every((r: any) => !r.emailDomain || r.emailDomain.endsWith(".example"))).toBe(true);
		expect(identities.every((r: any) => r.identifierMasked.includes("•••"))).toBe(true);
		expect(settings).toMatchObject({ captureEmails: true, storePersonalEmails: false });
	});

	it("is cleared by the nightly reset with the rest of the demo", () => {
		const models = DEMO_TABLES.map((t: { model: string }) => t.model);
		expect(models).toEqual(expect.arrayContaining(["aiAccountIdentity", "aiAccountSettings"]));
		expect(DEMO_TABLES.find((t: { model: string }) => t.model === "aiAccountIdentity").where(ids)).toEqual({ databaseConfigId: ids.databaseConfigId });
		expect(DEMO_TABLES.find((t: { model: string }) => t.model === "aiAccountSettings").where(ids)).toEqual({ organisationId: ids.organisationId });
	});
});

// SHIELD: the demo's infrastructure and repository scans, behind Kubernetes,
// Logs, Code security and Costs → Compute.
describe("the demo's infrastructure and code scans", () => {
	const { readFileSync, readdirSync } = require("fs") as typeof import("fs");
	const { join } = require("path") as typeof import("path");
	const { buildInfraTelemetry, CALL_SITES, CLUSTER, SERVER } = require("../../../scripts/demo/lib/infra");
	const { buildCodeScans, COST_TITLES, REPOSITORIES } = require("../../../scripts/demo/lib/code-scans");
	const { OTEL_TABLES } = require("../../../scripts/demo/lib/clickhouse");
	const now = Date.UTC(2026, 10, 6, 12, 0);
	const infra = () => buildInfraTelemetry({ seed: "northwind" }, { now, tenant: "demo_cfg_northwind" });
	const REPO = join(__dirname, "../../../../..");

	it("creates the logs and metrics tables exactly as the collector's init script does", () => {
		const asset = readFileSync(join(REPO, "assets/clickhouse-init.sh"), "utf8");
		for (const [name, ddl] of Object.entries(OTEL_TABLES as Record<string, string>)) {
			const match = asset.match(new RegExp(`--query "\\n(CREATE TABLE IF NOT EXISTS ${name}\\n[\\s\\S]*?)\\n"\\n`));
			expect(match).not.toBeNull();
			expect(ddl).toBe(match![1].replace(/\\`/g, "`"));
		}
	});

	it("is the same data from the same seed", () => {
		const a = infra();
		const b = infra();
		expect(a.otel_logs).toEqual(b.otel_logs);
		expect(a.awsBill).toEqual(b.awsBill);
		expect(a.otel_metrics_gauge.slice(0, 500)).toEqual(b.otel_metrics_gauge.slice(0, 500));
	});

	it("reports every pod minute by minute with its requests, and every node's capacity", () => {
		const { otel_metrics_gauge: rows } = infra();
		const names = new Set(rows.map((r: { MetricName: string }) => r.MetricName));
		for (const name of ["k8s.pod.cpu.usage", "k8s.pod.memory.working_set", "k8s.container.cpu_request", "k8s.container.memory_request", "k8s.node.allocatable_cpu", "k8s.node.allocatable_memory"]) expect(names.has(name)).toBe(true);
		const cluster = new Set(rows.map((r: { ResourceAttributes: Record<string, string> }) => r.ResourceAttributes["k8s.cluster.name"]));
		expect(Array.from(cluster)).toEqual([CLUSTER]);
		const pod = rows.filter((r: { MetricName: string }) => r.MetricName === "k8s.pod.cpu.usage");
		const first = pod[0].ResourceAttributes["k8s.pod.uid"];
		const minutes = new Set(pod.filter((r: { ResourceAttributes: Record<string, string> }) => r.ResourceAttributes["k8s.pod.uid"] === first).map((r: { TimeUnix: string }) => r.TimeUnix.slice(0, 16)));
		expect(minutes.size).toBe(2 * 24 * 60);
	});

	it("bills the cluster and the server under the projects Compute matches", () => {
		const { awsBill } = infra();
		const compute = awsBill.filter((r: { item: string }) => /elastic compute cloud/i.test(r.item)).map((r: { project: string }) => r.project);
		expect(new Set(compute)).toEqual(new Set([CLUSTER, SERVER.service]));
		expect(awsBill.every((r: { source: string; database_config_id: string }) => r.source === "aws_costs" && r.database_config_id === "demo_cfg_northwind")).toBe(true);
	});

	it("uses the CLI's own cost rule ids and titles", () => {
		const dir = join(REPO, "cli/internal/codescan/rules");
		const text = readdirSync(dir)
			.filter((f) => f.endsWith("-cost.yaml"))
			.map((f) => readFileSync(join(dir, f), "utf8"))
			.join("\n");
		for (const [id, title] of Object.entries(COST_TITLES as Record<string, string>)) {
			expect(text).toContain(`id: ${id}\n    title: ${title}\n`);
		}
	});

	it("gives every call site a cost finding at its file and line, so the ranking has something to rank", () => {
		const { findings } = buildCodeScans({ databaseConfigId: "demo_cfg_northwind" }, now);
		const stem = (f: string) => f.replace(/^(dist|src)\//, "").replace(/\.[a-z]+$/, "");
		for (const site of CALL_SITES as { app: string; file: string; line: number }[]) {
			expect(findings.some((f: { kind: string; app: string; file: string; line: number }) => f.kind === "cost" && f.app === site.app && stem(f.file) === stem(site.file) && f.line === site.line)).toBe(true);
		}
	});

	it("keeps cost findings out of the scan's security counts", () => {
		const { scans, findings } = buildCodeScans({ databaseConfigId: "demo_cfg_northwind" }, now);
		const latest = scans.filter((s: { id: string }) => !s.id.endsWith("_previous"));
		expect(latest).toHaveLength(REPOSITORIES.length);
		for (const scan of latest) {
			const own = findings.filter((f: { scanId: string }) => f.scanId === scan.id);
			expect(scan.codeFindings).toBe(own.filter((f: { kind: string }) => f.kind === "code").length);
		}
		expect(new Set(findings.map((f: { fingerprint: string }) => f.fingerprint)).size).toBe(findings.length);
	});

	it("resets repository scans with the rest of the demo", () => {
		expect(DEMO_TABLES.some((t: { model: string }) => t.model === "codeScan")).toBe(true);
	});
});
