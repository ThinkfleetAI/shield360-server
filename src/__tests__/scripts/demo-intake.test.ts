/** @jest-environment node */
// SHIELD: demo — the AI requests the demo seeds (scripts/demo/lib/intake.js),
// checked against the app's own workflow, effects and policy code. Pure: no
// database is touched here.
import { isIntakeId, INTAKE_LIMITS, INTAKE_STATUSES, FINAL_STATUSES } from "@/lib/platform/governance/intake/types";
import { TRANSITIONS } from "@/lib/platform/governance/intake/workflow";
import { readEffects, reviewOverdue } from "@/lib/platform/governance/intake/view";
import { planApprovedList } from "@/lib/platform/governance/intake/effects";
import { isApproved, parseApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";

const { buildWorld } = require("../../../scripts/demo/lib/world");
const { buildRecords, DEMO_TABLES, APPROVED_MODEL_PATTERNS } = require("../../../scripts/demo/lib/postgres");
const { APPROVED_MODEL } = require("../../../scripts/demo/lib/intake");
const { demoIds } = require("../../../scripts/demo/seed");

const NOW = Date.UTC(2026, 9, 9, 15, 30);
const DAY = 86_400_000;

type Row = Record<string, any>;

describe("demo AI requests", () => {
	const ids = demoIds({});
	const records = buildRecords(buildWorld("northwind"), ids, NOW);
	const requests: Row[] = records.intake.requests;
	const events: Row[] = records.intake.events;
	const eventsOf = (id: string) => events.filter((e) => e.requestId === id).sort((a, b) => a.createdAt - b.createdAt);
	const byName = (name: string) => requests.find((r) => r.name === name) as Row;
	const inventory = (key: string) => records.inventory.find((r: Row) => r.assetKey === key) as Row;
	const policy = () => {
		const [err, parsed] = parseApprovedModelsPolicy({ enabled: records.approvedModels.enabled, providers: JSON.parse(records.approvedModels.providers), models: JSON.parse(records.approvedModels.models) });
		expect(err).toBeNull();
		return parsed!;
	};

	it("is reproducible: the same seed and time give the same rows", () => {
		const again = buildRecords(buildWorld("northwind"), ids, NOW);
		expect(JSON.stringify(again.intake)).toEqual(JSON.stringify(records.intake));
		expect(requests.length).toBeGreaterThanOrEqual(8);
	});

	it("covers every status, in the demo environment only, with valid ids", () => {
		expect(new Set(requests.map((r) => r.status))).toEqual(new Set(INTAKE_STATUSES));
		expect(requests.filter((r) => r.status === "approved").length).toBeGreaterThanOrEqual(2);
		for (const row of [...requests, ...events]) {
			expect(isIntakeId(row.id)).toBe(true);
			expect(row.databaseConfigId).toBe(ids.databaseConfigId);
		}
		expect(new Set([...requests, ...events].map((r) => r.id)).size).toBe(requests.length + events.length);
		for (const r of requests) {
			expect(r.requestedDays).toBeGreaterThanOrEqual(INTAKE_LIMITS.daysMin);
			expect(r.requestedDays).toBeLessThanOrEqual(INTAKE_LIMITS.daysMax);
			expect(r.createdAt.getTime()).toBeLessThan(NOW);
			expect(r.updatedAt.getTime()).toBeLessThanOrEqual(NOW);
		}
		expect(byName("Ollama").infoQuestion).not.toBe("");
	});

	it("records every step as the app's workflow allows it", () => {
		for (const r of requests) {
			const steps = eventsOf(r.id);
			expect(steps[0]).toMatchObject({ action: "submit", fromStatus: null, toStatus: "submitted", actorUserId: r.requesterUserId });
			for (let i = 1; i < steps.length; i++) {
				const e = steps[i];
				const t = TRANSITIONS[e.action as keyof typeof TRANSITIONS];
				expect(t).toBeDefined();
				expect(e.fromStatus).toBe(steps[i - 1].toStatus);
				expect(t.from).toContain(e.fromStatus);
				expect(e.toStatus).toBe(t.to ?? e.fromStatus);
				expect(e.createdAt.getTime()).toBeGreaterThan(steps[i - 1].createdAt.getTime());
			}
			const last = steps[steps.length - 1];
			expect(last.toStatus).toBe(r.status);
			expect(r.createdAt).toEqual(steps[0].createdAt);
			expect(r.updatedAt).toEqual(last.createdAt);
			// Events carry no free text: codes and field names only.
			for (const e of steps) expect(Object.keys(e).sort()).toEqual(["action", "actorUserId", "changed", "createdAt", "databaseConfigId", "fromStatus", "id", "requestId", "toStatus"]);
		}
	});

	it("never lets a requester review or decide their own request", () => {
		for (const r of requests) {
			if (r.reviewerUserId) expect(r.reviewerUserId).not.toBe(r.requesterUserId);
			for (const e of eventsOf(r.id)) {
				const requesterStep = ["submit", "respond", "withdraw", "update"].includes(e.action);
				if (requesterStep) expect(e.actorUserId).toBe(r.requesterUserId);
				else expect(e.actorUserId).not.toBe(r.requesterUserId);
			}
		}
	});

	it("stores decisions as the workflow does, and effects the app can read", () => {
		for (const r of requests) {
			const decided = r.status === "approved" || r.status === "rejected";
			expect(Boolean(r.decidedAt)).toBe(decided);
			if (decided) {
				const effects = readEffects(r.effects);
				expect(effects.length).toBeGreaterThan(0);
				expect(effects).toEqual(r.effects);
			} else {
				expect(r.effects).toBeNull();
			}
			if (r.status === "approved") {
				expect(r.riskRating).toMatch(/^(low|medium|high)$/);
				expect(r.owner).not.toBe("");
				expect(r.decisionExpiresAt.getTime()).toBeGreaterThan(NOW);
				expect(r.decisionExpiresAt.getUTCHours()).toBe(23);
			}
			if (r.status === "rejected") expect(r.rejectionReason.length).toBeGreaterThanOrEqual(INTAKE_LIMITS.reasonMin);
			if (!FINAL_STATUSES.includes(r.status)) expect(r.decisionExpiresAt).toBeNull();
		}
	});

	it("approves a model that the approved-model list now enforces, with the decision in the inventory", () => {
		const r = byName(APPROVED_MODEL.model);
		expect(r).toMatchObject({ status: "approved", assetType: "model", assetKey: `model:${APPROVED_MODEL.model}`, vendor: APPROVED_MODEL.vendor });
		expect(readEffects(r.effects)).toEqual([
			{ kind: "inventory", outcome: "applied", code: "approved_by_exception" },
			{ kind: "approved_models", outcome: "applied", code: "model_added" },
		]);
		const now = policy();
		expect(now.models.length).toBeGreaterThan(0);
		expect(isApproved(now, r.vendor, r.name)).toBe(true);
		// Before the decision the list did not cover it, and the app's own plan adds it as seeded.
		const before = { ...now, models: APPROVED_MODEL_PATTERNS };
		expect(isApproved(before, r.vendor, r.name)).toBe(false);
		const plan = planApprovedList(before, r.vendor, r.name);
		expect(plan).toMatchObject({ outcome: "applied", code: "model_added" });
		expect(plan.next).toEqual(now);

		const record = inventory(r.assetKey);
		expect(record).toMatchObject({
			statusOverride: "exception",
			owner: r.owner,
			purpose: r.purpose,
			useCase: r.useCase,
			riskRating: r.riskRating,
			riskRationale: `Rated when AI request ${r.id} was approved.`,
			conditions: r.conditions,
		});
		expect(record.decisionExpiresAt).toEqual(r.decisionExpiresAt);
		expect(record.decidedAt).toEqual(r.decidedAt);
	});

	it("keeps every approved asset's inventory record on the decision", () => {
		for (const r of requests.filter((x) => x.status === "approved" && x.assetKey)) {
			expect(inventory(r.assetKey)).toMatchObject({ statusOverride: "exception", conditions: r.conditions, decisionExpiresAt: r.decisionExpiresAt });
		}
		const unseen = requests.find((x) => x.status === "approved" && !x.assetKey) as Row;
		expect(readEffects(unseen.effects)).toEqual([{ kind: "inventory", outcome: "skipped", code: "no_asset" }]);
	});

	it("rejects v0, which the inventory records as rejected (and the browser still reports in use)", () => {
		const r = requests.find((x) => x.assetKey === "tool:v0") as Row;
		expect(r.status).toBe("rejected");
		expect(readEffects(r.effects)).toEqual([{ kind: "inventory", outcome: "applied", code: "rejected" }]);
		const record = inventory("tool:v0");
		expect(record.statusOverride).toBe("rejected");
		expect(record.decidedAt).toEqual(r.decidedAt);
		// Rejected before the open "still in use" finding began (26 days ago).
		expect(NOW - r.decidedAt.getTime()).toBeGreaterThan(26 * DAY);
	});

	it("has a request waiting for review within the 14-day target, and none overdue", () => {
		const waiting = requests.filter((r) => r.status === "submitted");
		expect(waiting.some((r) => NOW - r.createdAt.getTime() < INTAKE_LIMITS.reviewTargetDays * DAY && r.dataCategories.length > 0 && r.assetKey)).toBe(true);
		const notApproved = waiting.map((r) => inventory(r.assetKey)).filter(Boolean);
		expect(notApproved.every((rec: Row) => !rec.statusOverride)).toBe(true);
		// So the intake.decisions check reads met, as the demo's control history says.
		expect(requests.filter((r) => reviewOverdue(r.status, r.createdAt, new Date(NOW)))).toEqual([]);
	});

	it("has an approval lapsing within 14 days, with its expiring alert", () => {
		const soon = requests.filter((r) => r.status === "approved" && r.decisionExpiresAt.getTime() - NOW <= INTAKE_LIMITS.expiringWithinDays * DAY);
		expect(soon.length).toBe(1);
		expect(soon[0].expiringAlertedFor).toEqual(soon[0].decisionExpiresAt);
		const alert = records.alerts.find((a: Row) => a.kind === "intake.expiring");
		expect(alert.link).toBe(`/compliance/ai-requests?request=${soon[0].id}`);
	});

	it("words intake alerts without the request's free text", () => {
		const alerts = records.alerts.filter((a: Row) => a.kind.startsWith("intake."));
		expect(alerts.map((a: Row) => a.kind).sort()).toEqual(["intake.decided", "intake.expiring", "intake.submitted"]);
		for (const a of alerts) {
			const text = `${a.title} ${a.body} ${JSON.stringify(a.attributes)}`;
			// SHIELD: a request tied to an inventory asset may be named by it (alertAssetName); nothing else typed appears.
			for (const r of requests) for (const field of [r.assetKey ? "" : r.name, r.purpose, r.justification, r.users, r.conditions, r.owner].filter((v) => v && v.length > 3)) expect(text).not.toContain(field);
		}
	});

	it("is cleared by the nightly reset, steps before requests", () => {
		const at = (name: string) => DEMO_TABLES.findIndex((t: { model: string }) => t.model === name);
		expect(at("aiIntakeEvent")).toBeGreaterThanOrEqual(0);
		expect(at("aiIntakeEvent")).toBeLessThan(at("aiIntakeRequest"));
	});
});

// SHIELD: demo — the colleague accounts that requests and reviews name
// (scripts/demo/lib/colleagues.js), and the intake check in the history.
describe("demo colleague accounts", () => {
	const { demoColleagues, COLLEAGUE_ID_PREFIX } = require("../../../scripts/demo/lib/colleagues");
	const { upsertColleagues } = require("../../../scripts/demo/lib/postgres");
	const { FIRST_REQUEST_DAYS_AGO } = require("../../../scripts/demo/lib/intake");
	const { checkStatusOn } = require("../../../scripts/demo/lib/compliance");
	const { DEMO_COLLEAGUE_ID_PREFIX, isDemoColleagueId } = jest.requireActual("@/lib/demo/config");
	const ids = demoIds({});
	const world = buildWorld("northwind");
	const colleagues: Row[] = demoColleagues(world);
	const records = buildRecords(world, ids, NOW);

	it("use the prefix every sign-in provider refuses, reserved addresses, names from the world and no admin role", () => {
		expect(COLLEAGUE_ID_PREFIX).toBe(DEMO_COLLEAGUE_ID_PREFIX);
		expect(colleagues.length).toBeGreaterThanOrEqual(5);
		expect(JSON.stringify(demoColleagues(buildWorld("northwind")))).toBe(JSON.stringify(colleagues));
		for (const c of colleagues) {
			expect(isDemoColleagueId(c.id)).toBe(true);
			expect(c.email).toMatch(/@[a-z0-9.-]+\.example$/);
			expect(world.people.some((p: Row) => p.displayName === c.name && p.email === c.email)).toBe(true);
			expect(["owner", "admin"]).not.toContain(c.role);
		}
		expect(new Set(colleagues.map((c) => c.id)).size).toBe(colleagues.length);
		expect(isDemoColleagueId(ids.userId)).toBe(false);
	});

	it("are every person a request or step names, besides the visitor, so no screen shows a raw id", () => {
		const known = new Set([ids.userId, ...colleagues.map((c) => c.id)]);
		for (const r of records.intake.requests as Row[]) {
			expect(known.has(r.requesterUserId)).toBe(true);
			if (r.reviewerUserId) expect(known.has(r.reviewerUserId)).toBe(true);
		}
		for (const e of records.intake.events as Row[]) if (e.actorUserId) expect(known.has(e.actorUserId)).toBe(true);
		// Past decisions are the Compliance officer's; the visitor can review the two waiting requests.
		const decided = (records.intake.requests as Row[]).filter((r) => r.decidedAt);
		expect(new Set(decided.map((r) => colleagues.find((c) => c.id === r.reviewerUserId)?.role))).toEqual(new Set(["compliance"]));
		for (const r of (records.intake.requests as Row[]).filter((x) => ["submitted", "in_review"].includes(x.status))) expect(r.requesterUserId).not.toBe(ids.userId);
	});

	it("are upserted with no password, no sign-in method and no membership outside the demo", async () => {
		const calls: Record<string, Row[]> = {};
		const model = (name: string) =>
			new Proxy(
				{},
				{
					get: (_t, op: string) => async (args: Row) => {
						(calls[`${name}.${op}`] ??= []).push(args);
						return op === "upsert" && name === "organisationUser" ? { id: `m_${args.create.userId}` } : {};
					},
				}
			);
		const prisma = { user: model("user"), account: model("account"), organisationUser: model("organisationUser"), projectUser: model("projectUser") };
		await upsertColleagues(prisma, ids, colleagues);
		expect(calls["user.upsert"]).toHaveLength(colleagues.length);
		for (const u of calls["user.upsert"]) {
			expect(u.create).not.toHaveProperty("password");
			expect(u.update.password).toBeNull();
		}
		expect(calls["account.deleteMany"].map((c) => c.where.userId)).toEqual(colleagues.map((c) => c.id));
		expect(calls["organisationUser.deleteMany"].every((c) => c.where.organisationId.not === ids.organisationId)).toBe(true);
		expect(calls["organisationUser.upsert"].every((c) => c.create.organisationId === ids.organisationId)).toBe(true);
		expect(calls["user.deleteMany"]).toBeUndefined();
	});

	it("reads intake.decisions as not applicable in the history before the first request, met from then on", () => {
		const dayOf = (ms: number) => Math.floor(ms / DAY);
		const first = Math.max(...(records.intake.requests as Row[]).map((r) => dayOf(NOW) - dayOf(r.createdAt.getTime())));
		expect(first).toBe(FIRST_REQUEST_DAYS_AGO);
		expect(checkStatusOn("intake.decisions", FIRST_REQUEST_DAYS_AGO + 1)).toBe("not_applicable");
		expect(checkStatusOn("intake.decisions", 120)).toBe("not_applicable");
		expect(checkStatusOn("intake.decisions", FIRST_REQUEST_DAYS_AGO)).toBe("met");
		expect(checkStatusOn("intake.decisions", 1)).toBe("met");
		// The same whatever time of day the seeder runs.
		for (const hour of [0, 3, 13, 23]) {
			const at = Date.UTC(2026, 9, 9, hour, 59);
			const rows = buildRecords(world, ids, at).intake.requests as Row[];
			const earliest = Math.min(...rows.map((r) => r.createdAt.getTime()));
			expect(dayOf(at) - dayOf(earliest)).toBe(FIRST_REQUEST_DAYS_AGO);
			expect(rows.every((r) => r.createdAt.getTime() < at)).toBe(true);
		}
	});
});
