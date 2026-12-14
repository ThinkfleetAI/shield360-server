/**
 * @jest-environment node
 *
 * SHIELD: AI attack agents (sdk/rasp/README.md "AI attack agents") — ingest
 * of `ai_attack_agent` events with their client kind and reason, the storage
 * migration, the settings input and stored row, and the signed config's
 * `attackAgents` block (left out at the defaults).
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/clickhouse/migrations/migration-helper", () => ({ __esModule: true, default: jest.fn(async () => ({ queriesRun: true })) }));

import AddRaspAttackAgentColumnsMigration, { raspAttackAgentColumnQueries } from "@/clickhouse/migrations/add-rasp-attack-agent-columns-migration";
import migrationHelper from "@/clickhouse/migrations/migration-helper";
import { RASP_EVENTS_SCHEMA } from "@/lib/platform/collector/schema";
import { raspConfigBody } from "@/lib/security/rasp/config";
import { checkRaspEvent } from "@/lib/security/rasp/events";
import { parseAttackAgentsInput, parseRaspSettingsInput, settingsOfRow, storedAttackAgents } from "@/lib/security/rasp/settings";
import { RASP_ATTACK_TYPES, RULE_PREFIX, defaultRaspSettings } from "@/lib/security/rasp/types";
import getMessage from "@/constants/messages";
import { readFileSync } from "fs";
import { join } from "path";
import { clientTypeMatches, CLIENT_TYPES } from "@/lib/security/rules/model";
import { parseReport } from "@/lib/security/defend/settings";
import { isAddressOrCidr } from "@/lib/platform/edge/waf-settings";
import { appNameOf } from "@/lib/security/app-identity";

const event = (over: Record<string, unknown> = {}) => ({
	"shield360.rasp.event_id": "0123456789abcdef0123456789abcdef",
	"shield360.rasp.app": "orders-api",
	"shield360.rasp.attack": "ai_attack_agent",
	"shield360.rasp.rule": "attack_agent.behavior",
	"shield360.rasp.decision": "blocked",
	"shield360.rasp.mode": "block",
	"shield360.rasp.sink": "http.attack_agent",
	...over,
});

describe("ingest", () => {
	it("knows the attack type and its rule prefix", () => {
		expect(RASP_ATTACK_TYPES).toContain("ai_attack_agent");
		expect(RULE_PREFIX.ai_attack_agent).toBe("attack_agent");
		expect(getMessage().RASP_ATTACK_LABELS.ai_attack_agent).toBeTruthy();
	});

	it("keeps the client kind and reason on ai_attack_agent events only, and drops values outside the lists", () => {
		const ok = checkRaspEvent(event({ "shield360.rasp.client_kind": "scanner", "shield360.rasp.reason": "fingerprint" }), {});
		expect(ok.ok && ok.attrs).toMatchObject({ "shield360.rasp.client_kind": "scanner", "shield360.rasp.reason": "fingerprint" });
		const bad = checkRaspEvent(event({ "shield360.rasp.client_kind": "human", "shield360.rasp.reason": "<script>" }), {});
		expect(bad.ok && bad.attrs["shield360.rasp.client_kind"]).toBeUndefined();
		expect(bad.ok && bad.attrs["shield360.rasp.reason"]).toBeUndefined();
		const other = checkRaspEvent(
			event({ "shield360.rasp.attack": "deception", "shield360.rasp.rule": "deception.hit", "shield360.rasp.client_kind": "scanner", "shield360.rasp.reason": "oast" }),
			{}
		);
		expect(other.ok && other.attrs["shield360.rasp.client_kind"]).toBeUndefined();
	});

	it("refuses a rule of another attack type", () => {
		expect(checkRaspEvent(event({ "shield360.rasp.rule": "sqli.userinput" }), {})).toEqual({ ok: false, reason: "rule" });
	});

	it("stores both in their own columns, added by a migration", async () => {
		const columns = RASP_EVENTS_SCHEMA.columns.map((c) => c.name);
		expect(columns).toEqual(expect.arrayContaining(["client_kind", "agent_reason"]));
		expect(raspAttackAgentColumnQueries().join("\n")).toMatch(/ADD COLUMN IF NOT EXISTS client_kind[\s\S]*ADD COLUMN IF NOT EXISTS agent_reason/);
		await AddRaspAttackAgentColumnsMigration("db-1");
		expect(migrationHelper).toHaveBeenCalledWith(expect.objectContaining({ clickhouseMigrationId: "add-rasp-attack-agent-columns", databaseConfigId: "db-1" }));
	});
});

describe("settings", () => {
	it("reads the input: defaults are null, fields in range kept, the rest refused with a message", () => {
		expect(parseAttackAgentsInput(undefined)).toEqual({ ok: true, attackAgents: null });
		expect(parseAttackAgentsInput({ threshold: 20, markTtlSeconds: 1800, retryAfterSeconds: 300, tripwire: false })).toEqual({ ok: true, attackAgents: null });
		expect(parseAttackAgentsInput({ threshold: 30, tripwire: true })).toEqual({ ok: true, attackAgents: { threshold: 30, markTtlSeconds: 1800, retryAfterSeconds: 300, tripwire: true } });
		for (const bad of [{ threshold: 4 }, { threshold: 20.5 }, { markTtlSeconds: 59 }, { retryAfterSeconds: "300" }, { retryAfterSeconds: 86401 }]) {
			const r = parseAttackAgentsInput(bad);
			expect(r.ok).toBe(false);
		}
		expect(parseAttackAgentsInput({ tripwire: "yes" }).ok).toBe(false);
		expect(parseAttackAgentsInput([1]).ok).toBe(false);
	});

	it("is part of the settings a request saves, and read back from the row", () => {
		const r = parseRaspSettingsInput({ app: "orders-api", attackAgents: { retryAfterSeconds: 600 } });
		expect(r.ok && r.settings.attackAgents).toEqual({ threshold: 20, markTtlSeconds: 1800, retryAfterSeconds: 600, tripwire: false });
		expect(parseRaspSettingsInput({ app: "orders-api", attackAgents: { threshold: 0 } }).ok).toBe(false);
		const row = { app: "orders-api", enabled: true, killSwitch: false, snippets: false, mode: "monitor", attacks: {}, allowCommands: [], allowHosts: [], allowFileRoots: [] };
		expect(settingsOfRow({ ...row, attackAgents: { threshold: 40, tripwire: true } }).attackAgents).toEqual({ threshold: 40, markTtlSeconds: 1800, retryAfterSeconds: 300, tripwire: true });
		expect(settingsOfRow({ ...row, attackAgents: {} }).attackAgents).toBeUndefined();
		expect(storedAttackAgents({ threshold: 99999 })).toBeNull();
	});
});

describe("signed config", () => {
	const managed = { managed: true, storesContent: false };
	it("sends attackAgents only when they are not the defaults", () => {
		const base = defaultRaspSettings("orders-api");
		expect(raspConfigBody(base, managed).attackAgents).toBeUndefined();
		const set = { ...base, attackAgents: { threshold: 10, markTtlSeconds: 600, retryAfterSeconds: 900, tripwire: true } };
		expect(raspConfigBody(set, managed).attackAgents).toEqual({ threshold: 10, markTtlSeconds: 600, retryAfterSeconds: 900, tripwire: true });
		expect(raspConfigBody(set, { managed: false, storesContent: false }).attackAgents).toBeUndefined();
	});

	it("passes the attack type's mode through like any other", () => {
		const base = { ...defaultRaspSettings("orders-api"), attacks: { ai_attack_agent: "block" as const } };
		expect(raspConfigBody(base, managed).attacks.ai_attack_agent).toBe("block");
	});
});

describe("client types (rules and Defend)", () => {
	const vectors = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "..", "..", "..", "..", "sdk", "rasp", "testdata", "ai-attack-agents.json"), "utf8"));

	it.each(vectors.clientTypeRules as { rule: string[]; clientType: string | null; match: boolean }[])("rule %j", (c) => {
		expect(clientTypeMatches(c.rule, c.clientType)).toBe(c.match);
	});

	it("lets rules name the two new types", () => {
		expect(CLIENT_TYPES).toEqual(expect.arrayContaining(["ai_attack_agent", "scanner"]));
	});

	it("accepts Defend events from SDKs that classify attack tools", () => {
		const r = parseReport({ app: "shop", events: [{ kind: "decision", decision: "deny", clientType: "scanner" }, { kind: "decision", decision: "deny", clientType: "ai_attack_agent" }] }, isAddressOrCidr, appNameOf);
		expect(r.ok).toBe(true);
	});
});
