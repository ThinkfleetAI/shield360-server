/**
 * @jest-environment node
 *
 * SHIELD: auditor access, enforced on the server on every request.
 *
 *  - An Auditor holds the Auditor role's read-only grants and nothing else,
 *    whatever role id or project role their membership carries; none at all
 *    once their access has ended or outside their one environment.
 *  - Routes that check a permission refuse them everything else: costs,
 *    telemetry, request contents, keys, billing, members, settings, and any
 *    change, including the Statement of Applicability.
 *  - getCurrentUser answers "nobody" for an Auditor asking for an API route
 *    outside the evidence they may read, so routes that check no permission
 *    are closed to them too; once access has ended, everything but signing
 *    out and switching organisation is.
 *  - The environment a session reads is theirs, whatever the request names.
 *  - Their audit log is their environment's records only.
 *  - For anybody who is not an Auditor, nothing changes.
 */
const mockHeaders = new Map<string, string>();
let mockHeadersAvailable = true;
jest.mock("next/headers", () => ({
	headers: () => {
		if (!mockHeadersAvailable) throw new Error("outside a request");
		return { get: (name: string) => mockHeaders.get(name.toLowerCase()) ?? null };
	},
}));

type Membership = Record<string, any> | null;
const mockState: { membership: Membership; configs: Record<string, any>; updates: any[]; failLookup: boolean } = {
	membership: null,
	configs: {},
	updates: [],
	failLookup: false,
};
const mockDb = {
	organisationUser: {
		findUnique: jest.fn(async (_args: any): Promise<Record<string, any> | null> => null),
		findFirst: jest.fn(async ({ where }: { where: Record<string, any> }) => {
			if (mockState.failLookup) throw new Error("database down");
			const m = mockState.membership;
			if (!m || m.userId !== where.userId) return null;
			if (where.role && m.role !== where.role) return null;
			return { ...m, projects: [] };
		}),
		// Claims a column only while it is still empty, as the real conditional update does.
		updateMany: jest.fn(async (args: any) => {
			mockState.updates.push(args);
			const m = mockState.membership;
			if (!m) return { count: 0 };
			const [column] = Object.keys(args.data);
			if (column === "accessExpiryRecordedAt" && m.accessExpiryRecordedAt) return { count: 0 };
			if (column === "accessLastRecordedAt" && m.accessLastRecordedAt) return { count: 0 };
			m[column] = args.data[column];
			return { count: 1 };
		}),
	},
	databaseConfig: {
		findUnique: jest.fn(async ({ where }: { where: { id: string } }) => mockState.configs[where.id] ?? null),
	},
	role: { findUnique: jest.fn(async () => null) },
	project: { findFirst: jest.fn(async () => null) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { currentPrincipal, allows } from "@/lib/rbac/permissions";
import { requireRouteAccess } from "@/lib/access/route-access";
import { getCurrentUser } from "@/lib/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { AUDITOR_PERMISSIONS, PERMISSIONS } from "@/lib/rbac/catalog";
import { auditorConfigView, auditorDatabaseConfig, refuseAuditorRequest } from "@/lib/auditor/access";
import { refuseAuditor } from "@/lib/auditor/route";
import { auditorListRow, withoutSpendEvidence } from "@/lib/platform/governance/inventory";
import {
	AUDITOR_MAX_DAYS,
	auditorAccessEnded,
	auditorMayRequest,
	auditorMayRequestAfterEnd,
	endOfUtcDay,
	parseAuditorInvite,
} from "@/lib/auditor/policy";
import { auditReaderOrganisation, auditReaderScope, environmentFilter } from "@/lib/platform/compliance/audit-log";
import { roleLanding, roleViewOf } from "@/lib/modules/role-views";
import { isReadAccessKey } from "@/lib/licensing/enforcement";
import getMessage from "@/constants/messages";

const NOW = new Date("2026-10-10T12:00:00.000Z");
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

function auditor(patch: Record<string, any> = {}) {
	return {
		id: "ou_auditor",
		organisationId: "org_a",
		userId: "user_aud",
		role: "auditor",
		roleId: "role_admin_somehow",
		currentProjectId: "proj_a",
		accessExpiresAt: new Date(Date.now() + 30 * 86_400_000),
		scopeDatabaseConfigId: "cfg_a",
		accessExpiryRecordedAt: null,
		accessLastRecordedAt: null,
		...patch,
	};
}

function request(path: string, method = "GET") {
	mockHeaders.clear();
	mockHeaders.set("x-shield360-request-path", path);
	mockHeaders.set("x-shield360-request-method", method);
}

beforeEach(() => {
	jest.clearAllMocks();
	mockHeadersAvailable = true;
	mockHeaders.clear();
	mockState.membership = auditor();
	mockState.updates = [];
	mockState.failLookup = false;
	mockState.configs = {
		cfg_a: { id: "cfg_a", projectId: "proj_a", environment: "production", project: { organisationId: "org_a" } },
		cfg_other_org: { id: "cfg_other_org", projectId: "proj_x", environment: "production", project: { organisationId: "org_x" } },
	};
	mocked(getCurrentUser).mockResolvedValue({ id: "user_aud", email: "auditor@firm.example" });
});

describe("the Auditor role", () => {
	it("only reads", () => {
		for (const key of AUDITOR_PERMISSIONS) {
			expect(PERMISSIONS.some((p) => p.key === key)).toBe(true);
			expect(isReadAccessKey(key)).toBe(true);
		}
		for (const forbidden of ["costs.read", "observability.read", "traces.read", "logs.read", "api_key.read", "billing.read", "organisation.read", "organisation.members", "db_config.manage", "metrics.read", "compliance.soa.manage", "risk.manage", "inventory.manage"]) {
			expect(AUDITOR_PERMISSIONS).not.toContain(forbidden);
		}
	});
});

describe("permissions", () => {
	it("are the Auditor role's alone, whatever role id the membership carries", async () => {
		const principal = await currentPrincipal();
		expect(principal?.roleKey).toBe("auditor");
		expect(Array.from(principal!.permissions).sort()).toEqual([...AUDITOR_PERMISSIONS].sort());
		expect(principal?.auditor).toEqual(expect.objectContaining({ databaseConfigId: "cfg_a", ended: false }));
		expect(principal?.projectId).toBe("proj_a");
		expect(mockDb.role.findUnique).not.toHaveBeenCalled();
	});

	it("are none once access has ended, or with no expiry, or outside the organization", async () => {
		for (const patch of [{ accessExpiresAt: new Date(Date.now() - 1000) }, { accessExpiresAt: null }, { scopeDatabaseConfigId: "cfg_other_org" }, { scopeDatabaseConfigId: "cfg_gone" }, { scopeDatabaseConfigId: null }]) {
			mockState.membership = auditor(patch);
			const principal = await currentPrincipal();
			expect(principal?.permissions.size).toBe(0);
			expect(principal?.auditor?.ended).toBe(true);
		}
	});

	it.each([
		["costs.read"],
		["observability.read"],
		["traces.read"],
		["metrics.read"],
		["api_key.read"],
		["billing.read"],
		["organisation.members"],
		["organisation.manage"],
		["db_config.manage"],
		["collector.policy"],
		["compliance.soa.manage"],
		["risk.manage"],
	])("refuse %s", async (key) => {
		const denied = await requireRouteAccess(key);
		expect(denied?.status).toBe(403);
	});

	it("allow the evidence reads while access lasts, and nothing after", async () => {
		for (const key of ["compliance.read", "risk.read", "inventory.read", "compliance.evidence.export", "compliance.audit.view"]) {
			expect(await requireRouteAccess(key)).toBeNull();
		}
		mockState.membership = auditor({ accessExpiresAt: new Date(Date.now() - 1000) });
		expect((await requireRouteAccess("compliance.read"))?.status).toBe(403);
	});

	it("through an API key, only in their own environment", async () => {
		// SHIELD: each key is bound to the config its token names.
		jest.doMock("@/lib/platform/api-keys", () => ({
			getAPIKeyInfo: async ({ apiKey }: { apiKey: string }) => [
				null,
				{ createdByUserId: "user_aud", databaseConfigId: apiKey.replace(/^key-/, "") },
			],
		}));
		mockDb.organisationUser.findUnique = jest.fn(async () => ({ ...auditor(), projects: [] })) as never;
		const keyRequest = (config: string) =>
			new Request("http://localhost/api/governance/controls", {
				headers: { Authorization: `Bearer key-${config}`, "x-database-config-id": config },
			});
		mockState.configs.cfg_b = { id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_a" } };
		expect((await currentPrincipal(keyRequest("cfg_a")))?.permissions.size).toBe(AUDITOR_PERMISSIONS.length);
		expect((await currentPrincipal(keyRequest("cfg_b")))?.permissions.size).toBe(0);
		// A key for one environment naming another in the header is nobody.
		const crossed = new Request("http://localhost/api/governance/controls", {
			headers: { Authorization: "Bearer key-cfg_b", "x-database-config-id": "cfg_a" },
		});
		expect(await currentPrincipal(crossed)).toBeNull();
	});
});

describe("routes that check no permission", () => {
	it("see an Auditor as nobody outside the evidence routes", async () => {
		for (const [path, method] of [
			["/api/costs/summary", "POST"],
			["/api/telemetry/traces", "POST"],
			["/api/observability/requests", "GET"],
			["/api/prompt/get", "GET"],
			["/api/chat/message", "POST"],
			["/api/clickhouse/migrate", "POST"],
			["/api/db-config", "POST"],
			["/api/db-config/current/cfg_b", "POST"],
			["/api/project/environment", "POST"],
			["/api/api-key", "GET"],
			["/api/organisation/org_a/members", "GET"],
			["/api/vault/get", "POST"],
			["/api/billing/subscription", "GET"],
			["/api/governance/controls/soa", "PATCH"],
			["/api/governance/risks", "POST"],
			["/api/governance/controls/../../costs", "GET"],
			// The inventory's asset page and export name people and machines and carry spend.
			["/api/governance/inventory/asset", "GET"],
			["/api/governance/inventory/export", "GET"],
		]) {
			request(path, method);
			expect(await refuseAuditorRequest("user_aud")).toBe(true);
		}
	});

	it("let an Auditor read the evidence, and record the access once a day", async () => {
		for (const [path, method] of [
			["/api/governance/controls", "GET"],
			["/api/governance/controls/soa", "GET"],
			["/api/governance/controls/history", "GET"],
			["/api/governance/evidence-package", "GET"],
			["/api/governance/risks", "GET"],
			["/api/governance/inventory", "GET"],
			["/api/compliance/audit", "POST"],
			["/api/me/access", "GET"],
			["/api/auth/session", "GET"],
			// The app shell: the connection check, the environment, their project.
			["/api/clickhouse", "POST"],
			["/api/db-config", "GET"],
			["/api/organisation/org_a/projects", "GET"],
		]) {
			request(path, method);
			expect(await refuseAuditorRequest("user_aud")).toBe(false);
		}
		const accesses = mocked(writeAuditEvent).mock.calls.filter(([e]) => e.action === "auditor.access");
		expect(accesses).toHaveLength(1);
		expect(accesses[0][1]).toEqual(expect.objectContaining({ actorId: "user_aud", organisationId: "org_a", databaseConfigId: "cfg_a" }));
	});

	it("are closed to an Auditor whose access has ended, but signing out and switching organization still work", async () => {
		mockState.membership = auditor({ accessExpiresAt: new Date(Date.now() - 1000) });
		request("/api/governance/controls", "GET");
		expect(await refuseAuditorRequest("user_aud")).toBe(true);
		request("/api/auth/signout", "POST");
		expect(await refuseAuditorRequest("user_aud")).toBe(false);
		request("/api/organisation/current/org_own", "POST");
		expect(await refuseAuditorRequest("user_aud")).toBe(false);
		// The end is written to the audit log once.
		const expiries = mocked(writeAuditEvent).mock.calls.filter(([e]) => e.action === "auditor.access.expired");
		expect(expiries).toHaveLength(1);
		expect(mockState.updates.some((u) => "accessExpiryRecordedAt" in u.data)).toBe(true);
	});

	it("keep an Auditor working in another organization out of the audited one's members", async () => {
		// Their own organisation is current; they are an Auditor of org_a.
		mockState.membership = { ...auditor(), organisationId: "org_own", role: "admin" };
		mockDb.organisationUser.findUnique = jest.fn(async ({ where }: any) =>
			where.organisationId_userId.organisationId === "org_a"
				? { role: "auditor", accessExpiresAt: new Date(Date.now() + 86_400_000), scopeDatabaseConfigId: "cfg_a" }
				: { role: "admin" }
		) as never;
		request("/api/organisation/org_a/members", "GET");
		expect(await refuseAuditorRequest("user_aud")).toBe(true);
		request("/api/organisation/org_a", "GET");
		expect(await refuseAuditorRequest("user_aud")).toBe(true);
		request("/api/organisation/org_a/projects", "GET");
		expect(await refuseAuditorRequest("user_aud")).toBe(false);
		// Their own organisation is theirs to manage as before.
		request("/api/organisation/org_own/members", "GET");
		expect(await refuseAuditorRequest("user_aud")).toBe(false);
	});

	it("keep an Auditor whose access has ended out of the audited organization's project list too", async () => {
		mockState.membership = { ...auditor(), organisationId: "org_own", role: "admin" };
		mockDb.organisationUser.findUnique = jest.fn(async () => ({ role: "auditor", accessExpiresAt: new Date(Date.now() - 1000), scopeDatabaseConfigId: "cfg_a" })) as never;
		request("/api/organisation/org_a/projects", "GET");
		expect(await refuseAuditorRequest("user_aud")).toBe(true);
	});

	it("fail closed for an Auditor when the request's path is unknown", async () => {
		mockHeaders.clear();
		expect(await refuseAuditorRequest("user_aud")).toBe(true);
	});
});

describe("anybody who is not an Auditor", () => {
	it("is never refused, whatever the route", async () => {
		mockState.membership = { ...auditor(), role: "member", accessExpiresAt: null, scopeDatabaseConfigId: null };
		request("/api/costs/summary", "POST");
		expect(await refuseAuditorRequest("user_aud")).toBe(false);
		expect(await auditorDatabaseConfig("user_aud")).toBeNull();
		mockState.membership = null;
		expect(await refuseAuditorRequest("user_aud")).toBe(false);
	});

	it("is not refused when the lookup itself fails", async () => {
		mockState.failLookup = true;
		request("/api/costs/summary", "POST");
		expect(await refuseAuditorRequest("user_aud")).toBe(false);
	});
});

describe("the environment", () => {
	it("is the Auditor's own, and none once their access has ended", async () => {
		mockHeadersAvailable = false;
		expect((await auditorDatabaseConfig("user_aud"))?.config?.id).toBe("cfg_a");
		mockState.membership = auditor({ accessExpiresAt: new Date(Date.now() - 1000) });
		expect(await auditorDatabaseConfig("user_aud")).toEqual({ config: null });
	});
});

describe("the audit log", () => {
	it("is narrowed to the Auditor's environment, never the organization's whole log", async () => {
		expect(await auditReaderScope()).toEqual({ organisationId: "org_a", environmentId: "cfg_a" });
		expect(await auditReaderOrganisation()).toBeNull();
		expect(environmentFilter("cfg_a")).toEqual({
			AND: [{ OR: [{ databaseConfigId: "cfg_a" }, { metadata: { path: ["tenantId"], equals: "cfg_a" } }] }],
		});
		expect(environmentFilter()).toEqual({});
		mockState.membership = auditor({ accessExpiresAt: new Date(Date.now() - 1000) });
		expect(await auditReaderScope()).toBeNull();
	});
});

describe("the allowlist", () => {
	it("is reads of the evidence, plus the audit log's POST queries", () => {
		expect(auditorMayRequest("/api/governance/controls", "GET")).toBe(true);
		expect(auditorMayRequest("/api/governance/controls", "POST")).toBe(false);
		expect(auditorMayRequest("/api/governance/controlsx", "GET")).toBe(false);
		expect(auditorMayRequest("/api/compliance/audit", "POST")).toBe(true);
		expect(auditorMayRequest("/api/compliance/audit/export", "POST")).toBe(true);
		expect(auditorMayRequest("/api/compliance/legal-holds", "GET")).toBe(false);
		expect(auditorMayRequest("/api/organisation/org_a/members", "GET")).toBe(false);
		expect(auditorMayRequestAfterEnd("/api/governance/controls", "GET")).toBe(false);
		expect(auditorMayRequestAfterEnd("/api/auth/signout", "POST")).toBe(true);
	});
});

describe("expiry", () => {
	it("is required, after today and at most 180 days away", () => {
		const m = getMessage();
		const body = (expiresOn?: string) => ({ email: "Auditor@Firm.example", databaseConfigId: "cfg_a", expiresOn });
		expect(parseAuditorInvite(body("2026-10-11"), NOW)).toEqual([null, { email: "auditor@firm.example", databaseConfigId: "cfg_a", expiresAt: new Date("2026-10-11T23:59:59.999Z") }]);
		expect(parseAuditorInvite(body("2027-04-08"), NOW)[1]).not.toBeNull();
		for (const bad of [undefined, "", "2026-10-09", "2027-04-09", "2026-02-30", "tomorrow"]) {
			expect(parseAuditorInvite(body(bad), NOW)).toEqual([m.AUDITOR_EXPIRY_REQUIRED(AUDITOR_MAX_DAYS), null]);
		}
		expect(parseAuditorInvite({ ...body("2026-10-11"), email: "nope" }, NOW)[0]).toBe(m.INVALID_EMAIL_FORMAT);
		expect(parseAuditorInvite({ ...body("2026-10-11"), databaseConfigId: "../x" }, NOW)[0]).toBe(m.AUDITOR_INVALID_ENVIRONMENT);
		expect(parseAuditorInvite("[]", NOW)[0]).toBe(m.MALFORMED_INPUTS);
		expect(endOfUtcDay("2026-13-01")).toBeNull();
	});

	it("ends access at the expiry, with no expiry, or with no environment", () => {
		expect(auditorAccessEnded({ accessExpiresAt: new Date(NOW.getTime() + 1), scopeDatabaseConfigId: "cfg_a" }, NOW)).toBe(false);
		expect(auditorAccessEnded({ accessExpiresAt: NOW, scopeDatabaseConfigId: "cfg_a" }, NOW)).toBe(true);
		expect(auditorAccessEnded({ accessExpiresAt: null, scopeDatabaseConfigId: "cfg_a" }, NOW)).toBe(true);
		expect(auditorAccessEnded({ accessExpiresAt: new Date(NOW.getTime() + 1), scopeDatabaseConfigId: null }, NOW)).toBe(true);
	});
});

describe("the AI inventory", () => {
	it("refuses an Auditor on the asset page and the export, and nobody else", async () => {
		const denied = await refuseAuditor(new Request("http://localhost/api/governance/inventory/export"));
		expect(denied?.status).toBe(403);
		mockState.membership = { ...auditor(), role: "member", accessExpiresAt: null, scopeDatabaseConfigId: null };
		expect(await refuseAuditor(new Request("http://localhost/api/governance/inventory/export"))).toBeNull();
	});

	it("gives an Auditor's list rows counts of people and machines, without usage", () => {
		const asset = {
			key: "vendor:openai",
			people: ["alice@corp.example"],
			machines: ["alice-macbook"],
			evidence: [{ source: "connector", name: "billing", count: 99.5, unit: "amount", first: null, last: null }],
			usage: { responses: 1, tokens: 2, seconds: 3, samples: 0, requests: 4, calls: 5 },
		} as never;
		const row = auditorListRow(asset) as Record<string, unknown>;
		expect(row).toEqual(expect.objectContaining({ peopleCount: 1, machineCount: 1 }));
		for (const field of ["usage", "people", "machines", "evidence"]) expect(row).not.toHaveProperty(field);
		expect(withoutSpendEvidence(asset).evidence).toEqual([]);
	});
});

describe("the app shell", () => {
	it("lists the Auditor's environment without its connection details", async () => {
		expect(await requireRouteAccess("db_config.read")).toBeNull();
		const view = auditorConfigView({ id: "cfg_a", name: "Default DB", environment: "production", host: "ch.internal", port: "8123", username: "admin", password: "x", database: "shield360_t_a", query: "q" });
		expect(view).toEqual(expect.objectContaining({ id: "cfg_a", environment: "production", host: "", port: "", username: "", password: null, database: "", query: null }));
		expect(view.permissions).toEqual({ canEdit: false, canDelete: false, canShare: false });
	});

	it("sends an Auditor from Home to Compliance → Controls, and nobody else", () => {
		expect(roleLanding(roleViewOf({ roleKey: "auditor" }))).toBe("/compliance");
		for (const key of ["admin", "member", "compliance", undefined, null]) expect(roleLanding(roleViewOf({ roleKey: key }))).toBeNull();
	});
});

describe("a principal check by itself", () => {
	it("never lets the Auditor grants reach a change", () => {
		const grants = new Set(AUDITOR_PERMISSIONS);
		for (const p of PERMISSIONS) if (!isReadAccessKey(p.key)) expect(allows(grants, p.key)).toBe(false);
	});
});
