import prisma from "@/lib/prisma";
import { isDeclared, normalisePermission, PERMISSION_ALIASES } from "@/lib/rbac/catalog";
import { allows } from "@/lib/rbac/permissions";
import { type Window } from "@/lib/platform/collector/queries";
import { dataCollector, type MetricParams } from "@/lib/platform/common";
import {
	OVERVIEW_SECTIONS,
	type AppsMetric,
	type AppsSection,
	type CardMeta,
	type BuildSection,
	type HomeOverview,
	type OverviewSectionId,
	type OverviewSections,
	type SectionData,
	type SectionResult,
} from "@/lib/platform/home/overview-types";
import {
	mapAgents,
	mapCompliance,
	mapCost,
	mapFleet,
	mapVisibility,
	withMeta,
	type DeviceLike,
} from "@/lib/platform/home/overview-rules";
import { SECTION_MODULES } from "@/lib/platform/home/overview-types";
import type { ModuleId } from "@/lib/modules/catalog";
import { consoleLog } from "@/utils/log";

// Home overview: the state of every area of Shield360 for one project's
// database config and one window, a card each.
//
// Nothing is calculated a second time. Each card is what its own area already
// reads — the Costs report, the Visibility summary, the Compliance overview,
// the gateway's agents and log, the collector's enrolment — reduced to its
// headline numbers.
//
// Each area is asked in parallel and answers on its own: one that fails, is
// slow, or has nothing to read from is reported as such and the rest of the
// page still arrives. An area the caller's role does not reach is not read at
// all, by the same permission its own routes check.

/** What each card needs, as the area's own routes ask for it. */
export const SECTION_ACCESS: Record<Exclude<OverviewSectionId, "build">, string> = {
	cost: "costs.read",
	visibility: "metrics.read",
	compliance: "compliance.read",
	apps: "observability.read",
	agents: "agent_access.read",
	fleet: "collector.read",
	alerts: "alerts.read",
};

/** The Build card is a set of areas; it is shown when any one of them may be read. */
export const BUILD_ACCESS: Record<Exclude<keyof BuildSection, "memoryConnectors">, string> = {
	prompts: "prompt.read",
	secrets: "vault.read",
	contexts: "context.read",
	documents: "agent_access.read",
};

/** A slow area is given up on rather than holding the page. */
export const SECTION_TIMEOUT_MS = 12_000;
/**
 * SHIELD: one number inside a card is given up on before its card is, so a
 * slow count leaves that number unknown rather than failing the whole card.
 */
export const READ_TIMEOUT_MS = 9_000;
/** SHIELD: the AI inventory line on the Compliance card is dropped rather than holding the card. */
const INVENTORY_TIMEOUT_MS = 8_000;

export type OverviewCaller = {
	userId: string;
	organisationId: string;
	permissions: Iterable<string>;
	/** SHIELD: product modules — the modules held; undefined or null where every module is. */
	modules?: readonly ModuleId[] | null;
};

export type OverviewInput = {
	tenantId: string;
	window: Window;
	zone: string;
	caller: OverviewCaller;
	environment?: string;
	sections?: OverviewSectionId[];
};

/** An area with nothing to read from in this deployment: no table, no source. */
export class SectionUnavailable extends Error {
	constructor(message = "unavailable") {
		super(message);
		this.name = "SectionUnavailable";
	}
}

const MISSING = /UNKNOWN_TABLE|doesn't exist|does not exist/i;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function isUnavailable(err: unknown): boolean {
	return err instanceof SectionUnavailable || MISSING.test(messageOf(err));
}

/**
 * Whether the caller's grants reach a permission, exactly as a route's check
 * decides it: a retired key stands for everything it covered, and an
 * undeclared key reaches nothing.
 */
export function callerCan(permissions: Iterable<string>): (access: string) => boolean {
	const grants = Array.from(permissions);
	return (access) => {
		if (!isDeclared(access)) return false;
		const wanted = PERMISSION_ALIASES[normalisePermission(access)] || [access];
		return wanted.every((key) => allows(grants, key));
	};
}

/** A read that was given up on; what it was waiting for is left to finish on its own. */
export class TimedOut extends Error {
	constructor() {
		super("timed out");
		this.name = "TimedOut";
	}
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new TimedOut()), ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function runSection<K extends OverviewSectionId>(
	id: K,
	allowed: boolean,
	load: () => Promise<SectionData[K]>
): Promise<SectionResult<SectionData[K] & CardMeta>> {
	if (!allowed) return { status: "forbidden" };
	try {
		const data = await withTimeout(load(), SECTION_TIMEOUT_MS);
		return { status: "ok", data: withMeta(id, data) };
	} catch (err) {
		if (isUnavailable(err)) return { status: "unavailable" };
		consoleLog(`Home overview: ${id} failed: ${messageOf(err).slice(0, 200)}`);
		return { status: "error" };
	}
}

/**
 * A number that is shown only when it can be read; a failure leaves it unknown,
 * not zero. SHIELD: a slow one too, so it cannot hold its card past the card's
 * own deadline. `failed` hears of a failure, for a card that says which of its
 * numbers could not be read.
 */
async function optional<T>(allowed: boolean, load: () => Promise<T>, failed?: () => void): Promise<T | null> {
	if (!allowed) return null;
	try {
		return await withTimeout(load(), READ_TIMEOUT_MS);
	} catch {
		failed?.();
		return null;
	}
}

const count = (value: unknown) => {
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : 0;
};

/** How many rows a project table holds. Tables are named by us, never by the request. */
async function countRows(table: string, tenantId: string, where = ""): Promise<number> {
	const { data, err } = await dataCollector(
		{ query: `SELECT count() AS total FROM ${table}${where ? ` WHERE ${where}` : ""}` },
		"query",
		tenantId
	);
	if (err) throw err instanceof Error ? err : new Error(String(err));
	return count((data as { total?: unknown }[] | undefined)?.[0]?.total);
}

const escapeLiteral = (value: string) => value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

export async function getHomeOverview(input: OverviewInput): Promise<HomeOverview> {
	const { tenantId, window, zone, caller } = input;
	const can = callerCan(caller.permissions);
	const wanted = new Set<OverviewSectionId>(input.sections?.length ? input.sections : OVERVIEW_SECTIONS);

	// The project and environment this database config belongs to, for the
	// areas kept per project rather than per database. Asked once.
	let placement: Promise<{ projectId: string | null; environment: string }> | undefined;
	const placed = () =>
		(placement ||= prisma.databaseConfig
			.findUnique({ where: { id: tenantId }, select: { projectId: true, environment: true } })
			.then((row) => ({ projectId: row?.projectId ?? null, environment: row?.environment || "production" })));

	const metricParams = (): MetricParams => ({
		timeLimit: { start: window.start.toISOString(), end: window.end.toISOString(), type: "CUSTOM" },
		selectedConfig: {},
		databaseConfigId: tenantId,
		...(input.environment ? { environment: input.environment } : {}),
	});

	const loaders: { [K in OverviewSectionId]: () => Promise<SectionResult<SectionData[K] & CardMeta>> } = {
		cost: () =>
			runSection("cost", can(SECTION_ACCESS.cost), async () => {
				// SHIELD: the report and total AI cost are shared with Home's summary, read at the same moment.
				const { sharedAiCost, sharedSpendReport } = await import("@/lib/platform/collector/spend-report-shared");
				// SHIELD: how many budgets are over or forecast to be, from their last run.
				// SHIELD: the total AI cost reads app usage from spans too; given up on
				// before the card is, so a slow read leaves that one figure unknown
				// (marked unread) instead of failing the whole card.
				const [report, aiCost, budgets] = await Promise.all([
					sharedSpendReport(window, tenantId, zone),
					optional(true, () => sharedAiCost(window, tenantId, zone)),
					optional(can("budgets.read"), async () => {
						const { projectId } = await placed();
						if (!projectId) return null;
						const { budgetsOverview } = await import("@/lib/budgets/service");
						return budgetsOverview(caller.organisationId, projectId, tenantId);
					}),
				]);
				return { ...mapCost(report, aiCost ? aiCost.total : null), budgets };
			}),

		visibility: () =>
			runSection("visibility", can(SECTION_ACCESS.visibility), async () => {
				const { getVisibilitySummary } = await import("@/lib/platform/collector/queries");
				const { listCollectorDevices } = await import("@/lib/platform/collector/enrollment");
				const [summary, devices] = await Promise.all([
					getVisibilitySummary(window, tenantId),
					optional(can("collector.read"), () => listCollectorDevices(tenantId)),
				]);
				return mapVisibility(summary, devices);
			}),

		compliance: () =>
			runSection("compliance", can(SECTION_ACCESS.compliance), async () => {
				const { getComplianceOverview } = await import("@/lib/platform/compliance/overview");
				// The audit part is read only for those who may read the audit log.
				const auditOrganisation = can("compliance.audit.view") ? caller.organisationId : null;
				// SHIELD: the AI inventory's line, read beside the rest and given up on
				// before the card is: the card never waits on it.
				const [overview, inventory] = await Promise.all([
					getComplianceOverview(tenantId, window, auditOrganisation, zone),
					optional(can("inventory.read"), async () => {
						const { getInventory } = await import("@/lib/platform/governance/inventory");
						const { summary } = await withTimeout(getInventory(tenantId), INVENTORY_TIMEOUT_MS);
						return { notApproved: summary.notApproved, unreviewed: summary.unreviewed };
					}),
				]);
				return { ...mapCompliance(overview), inventory };
			}),

		apps: () =>
			runSection("apps", can(SECTION_ACCESS.apps), async (): Promise<AppsSection> => {
				const params = metricParams();
				// SHIELD: the numbers that could not be read for this window. The
				// card shows the rest and marks these, rather than failing whole.
				const unread: AppsMetric[] = [];
				const traceCount = async (signal: "traces" | "exceptions", metric: AppsMetric) => {
					const { getTraceCount } = await import("@/lib/platform/traces/read");
					let summary: { err: unknown; total: number };
					try {
						summary = await withTimeout(getTraceCount(params, signal), READ_TIMEOUT_MS);
					} catch (err) {
						if (!(err instanceof TimedOut)) {
							// The telemetry source itself cannot be reached.
							throw new SectionUnavailable(messageOf(err));
						}
						consoleLog(`Home overview: apps ${signal} count timed out`);
						unread.push(metric);
						return null;
					}
					if (summary.err) {
						consoleLog(`Home overview: apps ${signal} count failed: ${messageOf(summary.err).slice(0, 200)}`);
						unread.push(metric);
						return null;
					}
					return summary.total;
				};
				// Counting requests is what the Telemetry page does, and it asks
				// for request contents; a role without them sees the rest.
				const readsTraces = can("traces.read");
				const [traces, errors, applications, evaluations, agentTests] = await Promise.all([
					readsTraces ? traceCount("traces", "traces") : Promise.resolve(null),
					readsTraces ? traceCount("exceptions", "errors") : Promise.resolve(null),
					optional(can("metrics.read"), async () => {
						const { getCostByApplication } = await import("@/lib/platform/llm/cost");
						const { data, err } = (await getCostByApplication(params)) as { data?: unknown; err?: unknown };
						if (err) throw new Error(messageOf(err));
						return Array.isArray(data) ? data.length : 0;
					}, () => unread.push("applications")),
					optional(can("evaluation.read"), async () => {
						const { getEvaluationAnalyticsSummary } = await import("@/lib/platform/evaluation/analytics");
						const { data, err } = await getEvaluationAnalyticsSummary(params);
						if (err || !data) throw new Error(messageOf(err));
						return { executions: data.executions, failed: data.failedScores, previousFailed: data.previous_failedScores };
					}),
					// SHIELD: agent tests' latest pass rate, from PostgreSQL.
					optional(can("agent_tests.read"), async () => {
						const { latestSummary } = await import("@/lib/agent-tests/summary");
						const summary = await latestSummary(tenantId);
						return { passRate: summary.passRate, regressed: summary.regressed, suites: summary.suites };
					}),
				]);
				return { traces, errors, applications, evaluations, agentTests, ...(unread.length ? { unread } : {}) };
			}),

		agents: () =>
			runSection("agents", can(SECTION_ACCESS.agents), async () => {
				const { listAgents } = await import("@/lib/platform/agent-gateway/identity");
				const { countGatewayCalls } = await import("@/lib/platform/agent-gateway/call-counts");
				const [agents, calls, discovered] = await Promise.all([
					listAgents(tenantId),
					countGatewayCalls(tenantId, window),
					// Agents seen in telemetry, as the Agents page lists them.
					optional(can("observability.read"), async () => {
						const { listAgents: listDiscovered } = await import("@/lib/platform/agents");
						const result = await listDiscovered({
							timeStart: window.start.toISOString(),
							timeEnd: window.end.toISOString(),
							filters: { source: ["controller", "sdk", "both"] },
							limit: 500,
							dbConfigId: tenantId,
						});
						return result.data.length;
					}),
				]);
				return mapAgents(agents, calls, discovered);
			}),

		build: async () => {
			const { requireMemoryAccess } = await import("@/lib/access/memory-route");
			const readsMemory = await requireMemoryAccess("read").then(
				() => true,
				() => false
			);
			const allowed = readsMemory || Object.values(BUILD_ACCESS).some(can);
			return runSection("build", allowed, async (): Promise<BuildSection> => {
				const [{ SHIELD360_PROMPTS_TABLE_NAME }, { SHIELD360_VAULT_TABLE_NAME }, { SHIELD360_CONTEXTS_TABLE_NAME }] =
					await Promise.all([
						import("@/lib/platform/prompt/table-details"),
						import("@/lib/platform/vault/table-details"),
						import("@/lib/platform/context/table-details"),
					]);
				const [prompts, secrets, contexts, documents, memoryConnectors] = await Promise.all([
					optional(can(BUILD_ACCESS.prompts), () => countRows(SHIELD360_PROMPTS_TABLE_NAME, tenantId)),
					// The vault lists a person's own secrets, so that is what is counted.
					optional(can(BUILD_ACCESS.secrets), async () => {
						const user = await prisma.user.findUnique({ where: { id: caller.userId }, select: { email: true } });
						if (!user?.email) return 0;
						return countRows(SHIELD360_VAULT_TABLE_NAME, tenantId, `created_by = '${escapeLiteral(user.email)}'`);
					}),
					optional(can(BUILD_ACCESS.contexts), () => countRows(SHIELD360_CONTEXTS_TABLE_NAME, tenantId)),
					optional(can(BUILD_ACCESS.documents), async () => {
						const { listDocumentSources } = await import("@/lib/platform/connectors/documents/source");
						return (await listDocumentSources(tenantId)).length;
					}),
					optional(readsMemory, async () => {
						const { projectId, environment } = await placed();
						if (!projectId) return 0;
						return prisma.connectorInstance.count({ where: { projectId, environment, category: "memory" } });
					}),
				]);
				return { prompts, secrets, contexts, documents, memoryConnectors };
			});
		},

		fleet: () =>
			runSection("fleet", can(SECTION_ACCESS.fleet), async () => {
				const { listCollectorDevices, listInstallKeys } = await import("@/lib/platform/collector/enrollment");
				const { getCollectorPolicy } = await import("@/lib/platform/collector/policy");
				const [devices, installKeys, policy, connectors, siem] = await Promise.all([
					listCollectorDevices(tenantId),
					listInstallKeys(tenantId),
					getCollectorPolicy(tenantId).catch(() => null),
					optional(can("connector.read"), async () => {
						const { projectId, environment } = await placed();
						if (!projectId) return 0;
						// Vendor connectors: the data source itself is the database config.
						return prisma.connectorInstance.count({
							where: { projectId, environment, category: { not: "datasource" } },
						});
					}),
					// SHIELD: SIEM export destinations visible from this project.
					optional(can("integrations.siem.read"), async () => {
						const { projectId } = await placed();
						const { destinationSummary } = await import("@/lib/platform/siem/store");
						return destinationSummary({ organisationId: caller.organisationId, projectId });
					}),
				]);
				return mapFleet({
					devices: devices as DeviceLike[],
					installKeys,
					connectors,
					guardLevel: policy?.agentGuard,
					siem,
				});
			}),

		alerts: () =>
			runSection("alerts", can(SECTION_ACCESS.alerts), async () => {
				const { alertsOverview } = await import("@/lib/alerts/service");
				const { projectId } = await placed();
				return alertsOverview(caller.organisationId, projectId);
			}),
	};

	const ids = OVERVIEW_SECTIONS.filter((id) => wanted.has(id));
	// SHIELD: product modules — an area of a module the organisation does not
	// hold is not read at all; its card is a teaser.
	const lockedModule = (id: OverviewSectionId) => {
		const owner = SECTION_MODULES[id];
		return caller.modules && owner !== "core" && !caller.modules.includes(owner) ? owner : null;
	};
	const results = await Promise.all(
		ids.map((id) => {
			const locked = lockedModule(id);
			return locked ? Promise.resolve({ status: "module_locked" as const, module: locked }) : loaders[id]();
		})
	);
	const sections: OverviewSections = {};
	ids.forEach((id, i) => {
		(sections as Record<string, unknown>)[id] = results[i];
	});

	return { window: { start: window.start.toISOString(), end: window.end.toISOString() }, sections };
}
