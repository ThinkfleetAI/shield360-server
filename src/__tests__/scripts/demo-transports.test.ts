/** @jest-environment node */
// SHIELD: transports — the demo's transports between development, staging and
// production: reproducible, every status the story needs, steps that follow
// the app's workflow, a second person deciding every one, scoped to the demo,
// and cleared by the nightly reset before they are written again.

const { buildWorld } = require("../../../scripts/demo/lib/world");
const { buildRecords, DEMO_TABLES } = require("../../../scripts/demo/lib/postgres");
const { environmentIds, FIRST_TRANSPORT_DAYS_AGO } = require("../../../scripts/demo/lib/transports");
const { demoIds } = require("../../../scripts/demo/seed");
import { TRANSITIONS } from "@/lib/platform/governance/transports/workflow";
import { isTransportId, transportReference } from "@/lib/platform/governance/transports/types";
import { storedItems, storedReleaseLog } from "@/lib/platform/governance/transports/view";
import { countTransports } from "@/lib/platform/governance/transports/evidence";
import { diffValues } from "@/lib/platform/change-control/diff";

type Row = Record<string, any>;
const NOW = Date.UTC(2026, 9, 14, 9, 30);
const DAY = 86_400_000;

describe("demo transports", () => {
	const ids = demoIds({});
	const records = buildRecords(buildWorld("northwind"), ids, NOW);
	const transports: Row[] = records.transports.transports;
	const events: Row[] = records.transports.events;
	const env = environmentIds(ids);

	it("is reproducible: the same seed and time give the same rows", () => {
		const again = buildRecords(buildWorld("northwind"), ids, NOW);
		expect(JSON.stringify(again.transports)).toEqual(JSON.stringify(records.transports));
		expect(transports).toHaveLength(6);
	});

	it("tells the story: rolled back, rejected, released last week, in staging, awaiting approval, a draft", () => {
		expect(transports.map((t) => [transportReference(t.number), t.status, t.sourceEnvironment, t.targetEnvironment])).toEqual([
			["TR-0001", "rolled_back", "staging", "production"],
			["TR-0002", "rejected", "development", "production"],
			["TR-0003", "released", "staging", "production"],
			["TR-0004", "released", "development", "staging"],
			["TR-0005", "submitted", "staging", "production"],
			["TR-0006", "draft", "development", "staging"],
		]);
		const lastWeek = transports[2];
		expect((NOW - lastWeek.releasedAt.getTime()) / DAY).toBeGreaterThan(6);
		expect((NOW - lastWeek.releasedAt.getTime()) / DAY).toBeLessThan(8);
		expect(lastWeek.items.map((i: Row) => [i.artifactType, i.fromVersion, i.toVersion].join(" "))).toEqual([expect.stringMatching(/^prompt 6\.0\.0 7\.0\.0$/), expect.stringMatching(/^approved_models #/)]);
		expect(lastWeek.items[1].before.models).toContain("claude-sonnet-4-5");
		expect(lastWeek.items[1].after.models).toContain("claude-haiku-4-5");
		expect(lastWeek.items[1].after.models).not.toContain("claude-sonnet-4-5");
		expect(transports[0].rollbackReason).toMatch(/^Eval regression/);
		expect(transports[4].items.map((i: Row) => i.artifactType)).toEqual(["prompt", "enforcement_policy"]);
	});

	it("keeps ids, items and logs in the shapes the app reads, scoped to the demo", () => {
		for (const t of transports) {
			expect(isTransportId(t.id)).toBe(true);
			expect([t.organisationId, t.projectId]).toEqual([ids.organisationId, ids.projectId]);
			expect([env.development, env.staging, env.production]).toEqual(expect.arrayContaining([t.sourceDatabaseConfigId, t.targetDatabaseConfigId]));
			expect(storedItems(t.items)).toEqual(t.items);
			expect(storedReleaseLog(t.releaseLog)).toEqual(t.releaseLog);
		}
		for (const e of events) expect(e.organisationId).toBe(ids.organisationId);
	});

	it("follows the app's workflow, with a second person deciding every transport", () => {
		for (const t of transports) {
			const steps = events.filter((e) => e.transportId === t.id).sort((a, b) => a.createdAt - b.createdAt);
			expect(steps[0]).toMatchObject({ action: "create", fromStatus: null, toStatus: "draft" });
			for (const step of steps.slice(1)) {
				const transition = TRANSITIONS[step.action as keyof typeof TRANSITIONS];
				expect([t.id, step.action, step.fromStatus]).toEqual([t.id, step.action, transition.from]);
				expect(step.toStatus).toBe(transition.to);
			}
			expect(steps[steps.length - 1].toStatus).toBe(t.status);
			if (t.approverUserId) expect(t.approverUserId).not.toBe(t.requesterUserId);
		}
	});

	it("counts as met evidence for production: every release approved by a second person, none overdue", () => {
		const prod = transports.filter((t) => t.targetDatabaseConfigId === env.production || t.sourceDatabaseConfigId === env.production);
		const counts = countTransports(prod as never, new Date(NOW));
		expect(counts).toMatchObject({ unapprovedReleases: 0, overdue: 0, waiting: 1 });
		const first = Math.min(...transports.map((t) => t.createdAt.getTime()));
		expect(Math.floor((NOW - first) / DAY)).toBeLessThanOrEqual(FIRST_TRANSPORT_DAYS_AGO);
	});

	it("is cleared by the nightly reset, steps before transports, with the environments' pins", () => {
		const at = (name: string) => DEMO_TABLES.findIndex((t: { model: string }) => t.model === name);
		expect(at("transportEvent")).toBeGreaterThanOrEqual(0);
		expect(at("transportEvent")).toBeLessThan(at("transport"));
		const pins = DEMO_TABLES.find((t: { model: string }) => t.model === "promptEnvironmentPin");
		expect(pins.where(ids)).toEqual({ databaseConfigId: { in: [env.production, env.development, env.staging] } });
	});

	it("show the policy change setting by setting, with no stray root row", () => {
		for (const t of transports) {
			for (const item of storedItems(t.items).filter((i) => i.artifactType === "enforcement_policy")) {
				const diff = diffValues((item.before as { overrides?: unknown }).overrides ?? {}, (item.after as { overrides?: unknown }).overrides ?? {});
				expect(diff.map((d) => d.path)).toEqual(["gatewayInjectionMode", "guardFailClosed", "sensitive.all.default"]);
			}
		}
	});
});

describe("the demo's development and staging configs", () => {
	const ids = demoIds({});
	const { extraConfigPassword } = require("../../../scripts/demo/lib/postgres");
	const prismaWith = (config: unknown) => ({ databaseConfig: { findUnique: jest.fn().mockResolvedValue(config) } });

	it("are made on a reseed too, sharing the sealed password production already holds", async () => {
		const prisma = prismaWith({ password: "sealed:prod", projectId: ids.projectId });
		await expect(extraConfigPassword(prisma, ids, { database: "d", username: "u", password: null })).resolves.toBe("sealed:prod");
		expect(prisma.databaseConfig.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: ids.databaseConfigId } }));
	});

	it("are not made without production, or from a config of another project", async () => {
		await expect(extraConfigPassword(prismaWith(null), ids, { password: null })).resolves.toBeNull();
		await expect(extraConfigPassword(prismaWith({ password: "sealed", projectId: "other" }), ids, { password: null })).resolves.toBeNull();
	});
});
