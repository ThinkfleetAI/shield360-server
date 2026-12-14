/**
 * @jest-environment node
 *
 * SHIELD: data retention — the setting's defaults, validation, and the rule
 * that an environment can only store less than its organisation.
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
	contentCaptureCeiling,
	DEFAULT_DATA_RETENTION,
	effectiveRetention,
	parseDataRetention,
	retentionFromRow,
	retentionOverrideFromRow,
	storesContent,
	validateRetentionOverride,
	widenedKeys,
	type DataRetentionSettings,
} from "@/lib/platform/retention/model";
import { isOrganisationLevel, isDeclared, SYSTEM_ROLES } from "@/lib/rbac/catalog";

const ALL_ON: DataRetentionSettings = { storeContent: true, storeToolContent: true, storeSensitiveValues: true, storeFreeText: true, storeActions: true, maskPii: false, keepKinds: [] };

describe("defaults", () => {
	it("store no content, keep tokenized actions and mask personal data", () => {
		expect(DEFAULT_DATA_RETENTION).toEqual({ storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: true, maskPii: true, keepKinds: [] });
		expect(retentionFromRow(null)).toEqual(DEFAULT_DATA_RETENTION);
		expect(storesContent(DEFAULT_DATA_RETENTION)).toBe(false);
	});

	it("read anything unreadable in a stored row as the strictest", () => {
		expect(retentionFromRow({ storeContent: "yes", storeToolContent: 1, maskPii: "no" } as never)).toEqual(DEFAULT_DATA_RETENTION);
		expect(retentionOverrideFromRow({ storeContent: null, maskPii: true, storeFreeText: "x" } as never)).toEqual({ maskPii: true });
	});
});

describe("parseDataRetention", () => {
	it("needs every key, each a boolean", () => {
		expect(parseDataRetention(ALL_ON)).toEqual({ ok: true, value: ALL_ON });
		expect(parseDataRetention({ ...ALL_ON, storeContent: "true" })).toMatchObject({ ok: false, reason: "shape", key: "storeContent" });
		const { maskPii: _m, ...missing } = ALL_ON;
		void _m;
		expect(parseDataRetention(missing)).toMatchObject({ ok: false, key: "maskPii" });
		expect(parseDataRetention(null)).toMatchObject({ ok: false });
		expect(parseDataRetention([])).toMatchObject({ ok: false });
	});
});

describe("environment overrides", () => {
	it("may only be stricter: off for a store switch, on for masking", () => {
		expect(validateRetentionOverride({ storeContent: false, maskPii: true }, ALL_ON)).toEqual({ ok: true, value: { storeContent: false, maskPii: true } });
		expect(validateRetentionOverride({ storeContent: true }, DEFAULT_DATA_RETENTION)).toMatchObject({ ok: false, reason: "widens", key: "storeContent" });
		expect(validateRetentionOverride({ maskPii: false }, DEFAULT_DATA_RETENTION)).toMatchObject({ ok: false, reason: "widens", key: "maskPii" });
	});

	it("drop values equal to the organization's and ignore null", () => {
		expect(validateRetentionOverride({ storeContent: false, storeToolContent: null }, DEFAULT_DATA_RETENTION)).toEqual({ ok: true, value: {} });
	});

	it("refuse anything but booleans", () => {
		expect(validateRetentionOverride({ storeContent: "off" }, ALL_ON)).toMatchObject({ ok: false, reason: "shape" });
		expect(validateRetentionOverride("x", ALL_ON)).toMatchObject({ ok: false, reason: "shape" });
	});

	it("are clamped on read, so a stored widening never applies", () => {
		// A row written before the organisation turned content off.
		expect(effectiveRetention(DEFAULT_DATA_RETENTION, { storeContent: true, maskPii: false })).toEqual(DEFAULT_DATA_RETENTION);
		expect(effectiveRetention(ALL_ON, { storeToolContent: false, maskPii: true })).toEqual({ ...ALL_ON, storeToolContent: false, maskPii: true });
		expect(effectiveRetention(ALL_ON, null)).toEqual(ALL_ON);
	});
});

describe("what a change needs confirming", () => {
	it("is every key that stores more", () => {
		expect(widenedKeys(DEFAULT_DATA_RETENTION, ALL_ON)).toEqual(["storeContent", "storeToolContent", "storeSensitiveValues", "storeFreeText", "maskPii"]);
		expect(widenedKeys(ALL_ON, DEFAULT_DATA_RETENTION)).toEqual([]);
	});
});

describe("the content capture coding agents are told", () => {
	it("is metadata only unless prompt or tool content is stored", () => {
		expect(contentCaptureCeiling(DEFAULT_DATA_RETENTION)).toBe("metadata_only");
		expect(contentCaptureCeiling({ ...DEFAULT_DATA_RETENTION, storeSensitiveValues: true, storeFreeText: true })).toBe("metadata_only");
		expect(contentCaptureCeiling({ ...DEFAULT_DATA_RETENTION, storeContent: true })).toBe("full");
		expect(contentCaptureCeiling({ ...DEFAULT_DATA_RETENTION, storeToolContent: true })).toBe("full");
	});
});

describe("the permission to change it", () => {
	it("is declared, organization-level, and held by owners and administrators only among the shipped roles", () => {
		expect(isDeclared("data_retention.manage")).toBe(true);
		expect(isOrganisationLevel("data_retention.manage")).toBe(true);
		const holders = SYSTEM_ROLES.filter((r) => r.permissions.includes("*") || r.permissions.includes("data_retention.manage")).map((r) => r.key);
		expect(holders).toEqual(expect.arrayContaining(["owner", "admin"]));
		expect(holders).not.toContain("member");
		expect(holders).not.toContain("compliance");
	});
});

describe("the migration", () => {
	const sql = readFileSync(join(__dirname, "../../../../../prisma/migrations/20261003090000_data_retention/migration.sql"), "utf8");
	const schema = readFileSync(join(__dirname, "../../../../../prisma/schema.prisma"), "utf8");

	it("gives every existing organization an explicit row with everything off and masking on", () => {
		const insert = sql.slice(sql.indexOf('INSERT INTO "data_retention_policy"'));
		expect(insert).toMatch(/FROM "organisations" o/);
		expect(insert).toMatch(/o\."id", false, false, false, false, true, CURRENT_TIMESTAMP/);
		expect(insert).toContain("ON CONFLICT");
	});

	it("defaults new rows to storing nothing", () => {
		for (const column of ["store_content", "store_tool_content", "store_sensitive_values", "store_free_text"]) {
			expect(sql).toContain(`"${column}" BOOLEAN NOT NULL DEFAULT false`);
		}
		expect(sql).toContain('"mask_pii" BOOLEAN NOT NULL DEFAULT true');
		const model = schema.slice(schema.indexOf("model DataRetentionPolicy {"), schema.indexOf("model DataRetentionOverride {"));
		// SHIELD: content capture — storeCredentials is the fifth, off too; capture_mode defaults to "off".
		expect(model.match(/@default\(false\)/g)).toHaveLength(5);
		expect(model).toMatch(/captureMode\s+String\s+@default\("off"\)/);
		expect(model).toMatch(/maskPii\s+Boolean\s+@default\(true\)/);
	});
});

// SHIELD: activity provenance — "Actions (tokenized)".
describe("storeActions", () => {
	const ORG = { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: true, maskPii: true, keepKinds: [] };

	it("is on by default, off in the strictest setting, and read as on from a row that predates it", async () => {
		const { STRICTEST_DATA_RETENTION } = await import("@/lib/platform/retention/model");
		expect(DEFAULT_DATA_RETENTION.storeActions).toBe(true);
		expect(STRICTEST_DATA_RETENTION.storeActions).toBe(false);
		expect(retentionFromRow({ storeContent: false } as never).storeActions).toBe(true);
		expect(retentionFromRow({ storeActions: false } as never).storeActions).toBe(false);
		expect(retentionFromRow({ storeActions: "yes" } as never).storeActions).toBe(false);
	});

	it("may be turned off by an environment, never on", () => {
		expect(effectiveRetention(ORG, { storeActions: false }).storeActions).toBe(false);
		expect(effectiveRetention({ ...ORG, storeActions: false }, { storeActions: true }).storeActions).toBe(false);
		expect(validateRetentionOverride({ storeActions: true }, { ...ORG, storeActions: false })).toEqual({ ok: false, reason: "widens", key: "storeActions" });
		expect(validateRetentionOverride({ storeActions: false }, ORG)).toEqual({ ok: true, value: { storeActions: false } });
	});

	it("is not content: it neither turns content capture to full nor needs content confirmation to stay on", () => {
		expect(storesContent(ORG)).toBe(false);
		expect(contentCaptureCeiling(ORG)).toBe("metadata_only");
		expect(widenedKeys({ ...ORG, storeActions: false }, ORG)).toEqual(["storeActions"]);
	});
});
