/**
 * @jest-environment node
 *
 * SHIELD: managed services — the pure rules a monitoring provider's staff are
 * held to: what they may request, the permissions they hold, and what a grant
 * and a finding must look like.
 */
import { PERMISSIONS, PROVIDER_PERMISSIONS, SYSTEM_ROLES, isFixedAccessRole, permission } from "@/lib/rbac/catalog";
import { isReadAccessKey } from "@/lib/licensing/enforcement";
import { allows } from "@/lib/rbac/permissions";
import {
	PROVIDER_GRANT_MAX_DAYS,
	PROVIDER_GRANT_MAX_STAFF,
	parseFindingInput,
	parseFindingStatus,
	parseGrantChange,
	parseGrantInput,
	providerGrantEnded,
	providerGrantStatus,
	providerMayRequest,
	providerReadKey,
} from "@/lib/managed/policy";
import { emailBelongsToProvider, managedProvider, parseDomains } from "@/lib/managed/providers";

// SHIELD: functional roles — Security and Finance came after these migrations; their stored rows are created with the catalog's grants.
const LATER_ROLES = ["security", "finance"];

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const may = (pathname: string, method = "GET", declaredKey: string | null = null, ended = false) =>
	providerMayRequest({ pathname, method, declaredKey, ended });

describe("the provider role", () => {
	it("holds only declared, non-sensitive reads, and the one write: reporting a finding", () => {
		for (const key of PROVIDER_PERMISSIONS) {
			const declared = permission(key);
			expect(declared).toBeDefined();
			expect(declared!.sensitive).toBeFalsy();
			// SHIELD: managed tiers — proposing an action is a write too; it never runs anything.
			if (key !== "managed_findings.create" && key !== "managed_actions.propose") expect(isReadAccessKey(key)).toBe(true);
		}
	});

	it("never holds request contents, logs, prompts, keys, reveals, exports, members or settings", () => {
		for (const key of [
			"traces.read",
			"logs.read",
			"observability.read",
			"coding_agents.read",
			"ai_code.read",
			"prompt.read",
			"context.read",
			"evaluation.read",
			"provenance.read",
			"compliance.dataprotection.view",
			"compliance.injection.view",
			"compliance.audit.view",
			"cases.reveal",
			"cases.review",
			"api_key.read",
			"vault.read",
			"connector.read",
			"billing.read",
			"organisation.members",
			"alerts.manage",
			"cases.manage",
			"managed_service.read",
			"managed_findings.manage",
		]) {
			expect(allows(PROVIDER_PERMISSIONS, key)).toBe(false);
		}
		expect(PROVIDER_PERMISSIONS.some((key) => key.includes("*"))).toBe(false);
	});

	it("is a fixed-access role nobody else holds the create permission of, except the owner's everything", () => {
		expect(isFixedAccessRole("provider")).toBe(true);
		expect(isFixedAccessRole("auditor")).toBe(true);
		expect(isFixedAccessRole("member")).toBe(false);
		const holders = SYSTEM_ROLES.filter((r) => allows(r.permissions, "managed_findings.create")).map((r) => r.key);
		expect(holders.sort()).toEqual(["owner", "provider"]);
	});

	it("gives the organization's own roles the findings to read and act on", () => {
		const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
		for (const key of ["admin", "compliance", "analyst", "member", "viewer"]) expect(allows(role(key), "managed_findings.read")).toBe(true);
		for (const key of ["admin", "compliance", "analyst"]) expect(allows(role(key), "managed_findings.manage")).toBe(true);
		expect(allows(role("viewer"), "managed_findings.manage")).toBe(false);
		expect(allows(role("admin"), "managed_service.manage")).toBe(true);
		expect(allows(role("member"), "managed_service.manage")).toBe(false);
	});

	it("declares every permission it names", () => {
		const keys = new Set(PERMISSIONS.map((p) => p.key));
		for (const key of ["managed_service.read", "managed_service.manage", "managed_findings.read", "managed_findings.create", "managed_findings.manage"]) {
			expect(keys.has(key)).toBe(true);
		}
	});
});

describe("what a provider's staff member may request", () => {
	it("reads screens' data with GET", () => {
		expect(may("/api/alerting/events")).toBe(true);
		expect(may("/api/cases")).toBe(true);
		expect(may("/api/managed/findings")).toBe(true);
	});

	it("posts a query only when the route declared one of their read permissions", () => {
		expect(may("/api/visibility/spend", "POST", "costs.read")).toBe(true);
		expect(may("/api/metrics/llm/cost/total", "POST", "metrics.read")).toBe(true);
		// A route that checks no permission, or a permission they do not hold, or a change.
		expect(may("/api/visibility/spend", "POST", null)).toBe(false);
		expect(may("/api/traces/request", "POST", "traces.read")).toBe(false);
		expect(may("/api/alerting/events/a1/acknowledge", "POST", "alerts.manage")).toBe(false);
		expect(may("/api/managed/findings", "POST", "managed_findings.create")).toBe(true);
		expect(may("/api/managed/findings/f1", "PATCH", "managed_findings.manage")).toBe(false);
		// The create key is a write: declaring it opens no other POST.
		expect(may("/api/alerting/rules", "POST", "managed_findings.create")).toBe(false);
		expect(providerReadKey("managed_findings.create")).toBe(false);
		expect(providerReadKey("costs:read")).toBe(true);
	});

	// SHIELD: security journey — a comment on a recommendation; dismissing or assigning one stays refused.
	it("comments on a security journey recommendation, and nothing else there", () => {
		expect(may("/api/security/journey/detection.red_team/comments", "POST")).toBe(true);
		expect(may("/api/security/journey/detection.red_team", "POST")).toBe(false);
		expect(may("/api/security/journey/detection.red_team/comments", "DELETE")).toBe(false);
		expect(may("/api/security/journey/detection.red_team/comments", "POST", null, true)).toBe(false);
	});

	it("never changes anything with PUT, PATCH or DELETE, whatever was declared", () => {
		for (const method of ["PUT", "PATCH", "DELETE"]) {
			expect(may("/api/alerting/rules/r1", method, "alerts.read")).toBe(false);
			expect(may("/api/budgets/b1", method, "budgets.read")).toBe(false);
		}
	});

	it("never exports, downloads or reveals, even with GET", () => {
		for (const path of [
			"/api/visibility/spend-report/export",
			"/api/organisation/export/org_a/download",
			"/api/cases/reveal",
			"/api/visibility/ai-accounts/reveal",
			"/api/governance/evidence-package/p1/download",
		]) {
			expect(may(path)).toBe(false);
			expect(may(path, "POST", "costs.read")).toBe(false);
		}
	});

	it("never reads who works at the organization or how they sign in", () => {
		for (const path of [
			"/api/organisation/org_a/members",
			"/api/organisation/org_a/invite",
			"/api/organisation/members/u1/role",
			"/api/organisation/roles",
			"/api/organisation/auditors",
			"/api/organisation/sso",
			"/api/organisation/scim/tokens",
			"/api/visibility/roster",
			"/api/visibility/directory",
			"/api/visibility/person-data",
			"/api/visibility/ai-accounts",
			"/api/api-key",
			"/api/vault/get",
		]) {
			expect(may(path)).toBe(false);
		}
		// The organisation itself, its projects, and choosing one to work in.
		expect(may("/api/organisation")).toBe(true);
		expect(may("/api/organisation/org_a")).toBe(true);
		expect(may("/api/organisation/org_a/projects")).toBe(true);
		expect(may("/api/organisation/org_a/projects/current/proj_1", "POST")).toBe(true);
	});

	it("can always sign in and out and move to another organization", () => {
		expect(may("/api/auth/signout", "POST", null, true)).toBe(true);
		expect(may("/api/organisation/current/org_b", "POST", null, true)).toBe(true);
		expect(may("/api/organisation/invitation/inv_1", "POST", null, true)).toBe(true);
	});

	it("reads almost nothing once the grant has ended", () => {
		expect(may("/api/me/access", "GET", null, true)).toBe(true);
		expect(may("/api/organisation", "GET", null, true)).toBe(true);
		expect(may("/api/alerting/events", "GET", null, true)).toBe(false);
		expect(may("/api/visibility/spend", "POST", "costs.read", true)).toBe(false);
		expect(may("/api/managed/findings", "POST", null, true)).toBe(false);
	});

	it("refuses paths with dot segments or doubled slashes", () => {
		expect(may("/api/alerting/../organisation/org_a/members")).toBe(false);
		expect(may("/api//organisation/org_a/members")).toBe(false);
		expect(may("api/alerting/events")).toBe(false);
	});
});

describe("grants", () => {
	it("ends when revoked, past its expiry, or without one", () => {
		const future = new Date(Date.now() + 86_400_000);
		expect(providerGrantEnded({ expiresAt: future, revokedAt: null })).toBe(false);
		expect(providerGrantEnded({ expiresAt: future, revokedAt: new Date() })).toBe(true);
		expect(providerGrantEnded({ expiresAt: new Date(Date.now() - 1000), revokedAt: null })).toBe(true);
		expect(providerGrantEnded({ expiresAt: null, revokedAt: null })).toBe(true);
		expect(providerGrantEnded(null)).toBe(true);
		expect(providerGrantStatus({ expiresAt: future, revokedAt: new Date() })).toBe("revoked");
	});

	it("names only the provider's staff, until a day within the limit", () => {
		const ok = parseGrantInput({ providerKey: "shield360", expiresOn: day(30), staff: ["Ana@Shield360.ai", "ana@shield360.ai"] });
		expect(ok[0]).toBeNull();
		expect(ok[1]!.staff).toEqual(["ana@shield360.ai"]);
		expect(ok[1]!.expiresAt.toISOString().endsWith("T23:59:59.999Z")).toBe(true);
		for (const body of [
			null,
			[],
			{ providerKey: "acme", expiresOn: day(30), staff: ["ana@shield360.ai"] },
			{ providerKey: "shield360", staff: ["ana@shield360.ai"] },
			{ providerKey: "shield360", expiresOn: day(-1), staff: ["ana@shield360.ai"] },
			{ providerKey: "shield360", expiresOn: day(PROVIDER_GRANT_MAX_DAYS + 2), staff: ["ana@shield360.ai"] },
			{ providerKey: "shield360", expiresOn: day(30), staff: [] },
			{ providerKey: "shield360", expiresOn: day(30), staff: "ana@shield360.ai" },
			{ providerKey: "shield360", expiresOn: day(30), staff: ["somebody@customer.example"] },
			{ providerKey: "shield360", expiresOn: day(30), staff: ["ana@evil-shield360.ai"] },
			{ providerKey: "shield360", expiresOn: day(30), staff: ["ana@shield360.ai.evil.example"] },
			{ providerKey: "shield360", expiresOn: day(30), staff: Array.from({ length: PROVIDER_GRANT_MAX_STAFF + 1 }, (_, i) => `p${i}@shield360.ai`) },
		]) {
			expect(parseGrantInput(body)[0]).not.toBeNull();
		}
	});

	it("changes a grant only with something to change, and adds only the provider's staff", () => {
		const provider = managedProvider("shield360")!;
		expect(parseGrantChange({}, provider)[0]).not.toBeNull();
		expect(parseGrantChange({ addStaff: ["x@customer.example"] }, provider)[0]).not.toBeNull();
		expect(parseGrantChange({ expiresOn: day(-3) }, provider)[0]).not.toBeNull();
		// Somebody can be taken off whatever their address is now.
		expect(parseGrantChange({ removeStaff: ["Left@Elsewhere.example"] }, provider)[1]!.removeStaff).toEqual(["left@elsewhere.example"]);
		expect(parseGrantChange({ expiresOn: day(10), addStaff: ["bo@thinkfleet.ai"] }, provider)[1]!.addStaff).toEqual(["bo@thinkfleet.ai"]);
	});

	it("reads provider domains from the setting, exactly", () => {
		expect(parseDomains("Partner.example, bad domain,,", ["d.example"])).toEqual(["partner.example"]);
		expect(parseDomains("", ["d.example"])).toEqual(["d.example"]);
		const provider = managedProvider("shield360", { SHIELD360_MANAGED_PROVIDER_DOMAINS: "msp.example" })!;
		expect(emailBelongsToProvider(provider, "a@msp.example")).toBe(true);
		expect(emailBelongsToProvider(provider, "a@shield360.ai")).toBe(false);
		expect(emailBelongsToProvider(provider, "a@sub.msp.example")).toBe(false);
	});
});

describe("findings", () => {
	const valid = { severity: "high", category: "spend", title: "Opus on autopilot", summary: "Three CI jobs call Opus every five minutes." };

	it("accepts a finding with ids for references and drops nothing silently", () => {
		const [err, input] = parseFindingInput({ ...valid, refs: { alerts: ["a1", "a1"], cases: ["c1"] }, externalId: "ops:42" });
		expect(err).toBeNull();
		expect(input!.refs).toEqual({ alerts: ["a1"], cases: ["c1"], analystFindings: [] });
		expect(input!.recommendation).toBeNull();
	});

	it("refuses bad severities, categories, empty or overlong text and malformed references", () => {
		for (const body of [
			null,
			{ ...valid, severity: "urgent" },
			{ ...valid, category: "gossip" },
			{ ...valid, title: "   " },
			{ ...valid, title: "x".repeat(201) },
			{ ...valid, summary: "" },
			{ ...valid, summary: "x".repeat(4001) },
			{ ...valid, recommendation: "x".repeat(4001) },
			{ ...valid, refs: { alerts: ["a b"] } },
			{ ...valid, refs: { alerts: "a1" } },
			{ ...valid, databaseConfigId: "cfg a; drop" },
			{ ...valid, externalId: "x".repeat(200) },
		]) {
			expect(parseFindingInput(body)[0]).not.toBeNull();
		}
	});

	it("strips control characters from the text", () => {
		const [, input] = parseFindingInput({ ...valid, title: "Spend\u0000 spike\u0007" });
		expect(input!.title).toBe("Spend spike");
	});

	it("reads a status change with an optional note", () => {
		expect(parseFindingStatus({ status: "resolved", note: " fixed " })[1]).toEqual({ status: "resolved", note: "fixed" });
		expect(parseFindingStatus({ status: "closed" })[0]).not.toBeNull();
		expect(parseFindingStatus({ status: "resolved", note: "x".repeat(1001) })[0]).not.toBeNull();
	});
});

describe("the migration", () => {
	const { readFileSync } = jest.requireActual("fs") as typeof import("fs");
	const { join } = jest.requireActual("path") as typeof import("path");
	const MIGRATION = readFileSync(join(__dirname, "../../../../prisma/migrations/20261108090000_managed_services/migration.sql"), "utf8");
	const grantedInMigration = (permission: string) => {
		const statement = MIGRATION.split(";").find((s) => s.includes(`array_append("permissions", '${permission}')`));
		const keys = /"key" IN \(([^)]+)\)/.exec(statement ?? "")?.[1] ?? "";
		return keys
			.split(",")
			.map((k) => k.trim().replace(/'/g, ""))
			.filter(Boolean)
			.sort();
	};
	// Owners hold "*"; the provider role's row is created with the catalog's grants.
	const holders = (permission: string) =>
		SYSTEM_ROLES.filter((r) => r.key !== "owner" && r.key !== "provider" && !LATER_ROLES.includes(r.key) && r.permissions.includes(permission))
			.map((r) => r.key)
			.sort();

	it("writes the same grants into the stored system roles as the code ships", () => {
		for (const key of ["managed_service.read", "managed_service.manage", "managed_findings.read", "managed_findings.manage"]) {
			expect(grantedInMigration(key)).toEqual(holders(key));
		}
		// Only a provider reports findings: no stored role is given the create permission.
		expect(grantedInMigration("managed_findings.create")).toEqual([]);
	});
});
