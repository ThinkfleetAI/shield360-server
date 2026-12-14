/**
 * @jest-environment node
 *
 * SHIELD: transports — building items, releasing and rolling back, with the
 * artifact writers replaced by an in-memory environment: the release writes
 * the approved "after" state, rollback the "before" state, a release run
 * twice changes nothing the second time, a target changed by other means
 * stops the run before anything is written, and a failure part way leaves a
 * log a second run finishes from. Also the approved-model cost estimate and
 * the prompt line diff.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));

import type { ArtifactIO } from "@/lib/platform/governance/transports/artifacts";
import { buildItems, runItems } from "@/lib/platform/governance/transports/records";
import { planItems, sameState } from "@/lib/platform/governance/transports/plan";
import { approvedModelsImpact } from "@/lib/platform/governance/transports/impact";
import { lineDiff } from "@/lib/platform/governance/transports/text-diff";
import type { ArtifactSnapshot, ArtifactType, TransportItem, TransportView } from "@/lib/platform/governance/transports/types";

type Env = Map<string, ArtifactSnapshot>;
const key = (type: ArtifactType, k: string) => `${type}:${k}`;

/** An in-memory pair of environments, and every write made to them. */
function memoryIO(envs: Record<string, Env>, failOn?: string) {
	const writes: { type: ArtifactType; key: string; config: string; snapshot: ArtifactSnapshot }[] = [];
	const io: ArtifactIO = {
		read: jest.fn(async (type, k, config) => envs[config]?.get(key(type, k)) ?? null),
		write: jest.fn(async (type, k, config, snapshot) => {
			if (failOn === key(type, k)) throw Object.assign(new Error("boom"), { code: "approved_models_invalid" });
			writes.push({ type, key: k, config, snapshot });
			envs[config].set(key(type, k), snapshot);
			return type === "prompt" ? "pinned" : "saved";
		}),
	};
	return { io, writes };
}

const PROMPT_V7 = { version: "7.0.0", text: "Answer from the knowledge base.", pinned: true };
const PROMPT_V8 = { version: "8.0.0", text: "Answer from the knowledge base.\\nRefunds over $500 go to a person.", pinned: false };
const MODELS_BEFORE = { enabled: true, providers: ["anthropic", "openai"], models: ["claude-sonnet-4-5", "gpt-4o"] };
const MODELS_AFTER = { enabled: true, providers: ["openai", "anthropic"], models: ["gpt-4o", "claude-haiku-4-5"] };

function environments() {
	return {
		cfg_stg: new Map<string, ArtifactSnapshot>([
			[key("prompt", "support-assistant"), PROMPT_V8],
			[key("approved_models", "approved-models"), MODELS_AFTER],
			[key("enforcement_policy", "enforcement-overrides"), { overrides: { "sensitive.all.default": "block" } }],
		]),
		cfg_prod: new Map<string, ArtifactSnapshot>([
			[key("prompt", "support-assistant"), PROMPT_V7],
			[key("approved_models", "approved-models"), MODELS_BEFORE],
			[key("enforcement_policy", "enforcement-overrides"), { overrides: {} }],
		]),
	};
}

const REFS = [
	{ artifactType: "prompt" as const, artifactKey: "support-assistant" },
	{ artifactType: "approved_models" as const, artifactKey: "approved-models" },
	{ artifactType: "enforcement_policy" as const, artifactKey: "enforcement-overrides" },
];

function transportOf(items: TransportItem[]): TransportView {
	return {
		id: "ctransport0000000000000001",
		reference: "TR-0001",
		title: "v8",
		description: "",
		status: "approved",
		sourceDatabaseConfigId: "cfg_stg",
		targetDatabaseConfigId: "cfg_prod",
		sourceEnvironment: "staging",
		targetEnvironment: "production",
		requesterUserId: "u_req",
		approverUserId: "u_mgr",
		releasedByUserId: null,
		rolledBackByUserId: null,
		decisionReason: "",
		rollbackReason: "",
		submittedAt: null,
		decidedAt: null,
		releasedAt: null,
		rolledBackAt: null,
		createdAt: "2026-10-13T00:00:00.000Z",
		updatedAt: "2026-10-13T00:00:00.000Z",
		items,
		releaseLog: [],
	};
}
const CTX = { organisationId: "org_a", userId: "u_mgr", approverUserId: "u_mgr" };

describe("building a transport's items", () => {
	it("takes the target's state as before and the source's as after, and pins prompts", async () => {
		const envs = environments();
		const { io, writes } = memoryIO(envs);
		const [refused, items] = await buildItems(REFS, "cfg_stg", "cfg_prod", io);
		expect(refused).toBeNull();
		expect(writes).toEqual([]);
		expect(items.map((i) => [i.artifactType, i.fromVersion.length > 0, i.toVersion.length > 0])).toEqual([
			["prompt", true, true],
			["approved_models", true, true],
			["enforcement_policy", true, true],
		]);
		expect(items[0]).toMatchObject({ fromVersion: "7.0.0", toVersion: "8.0.0", before: PROMPT_V7, after: { ...PROMPT_V8, pinned: true } });
		expect(items[1]).toMatchObject({ before: MODELS_BEFORE, after: MODELS_AFTER });
	});

	it("refuses an artifact missing from the source, or the same in both", async () => {
		const envs = environments();
		const { io } = memoryIO(envs);
		expect((await buildItems([{ artifactType: "prompt", artifactKey: "nope" }], "cfg_stg", "cfg_prod", io))[0]?.status).toBe(400);
		envs.cfg_prod.set(key("approved_models", "approved-models"), { ...MODELS_AFTER, models: [...MODELS_AFTER.models].reverse() });
		expect((await buildItems([REFS[1]], "cfg_stg", "cfg_prod", io))[0]?.status).toBe(400);
	});

	it("lets an unpinned prompt at the same version be transported, to pin the target", async () => {
		const envs = environments();
		envs.cfg_prod.set(key("prompt", "support-assistant"), { ...PROMPT_V8, pinned: false });
		const { io } = memoryIO(envs);
		const [refused, items] = await buildItems([REFS[0]], "cfg_stg", "cfg_prod", io);
		expect(refused).toBeNull();
		expect(items[0].after).toMatchObject({ version: "8.0.0", pinned: true });
	});
});

describe("release and rollback", () => {
	async function approved() {
		const envs = environments();
		const { io } = memoryIO(envs);
		const [, items] = await buildItems(REFS, "cfg_stg", "cfg_prod", io);
		return { envs, transport: transportOf(items) };
	}

	it("writes each item's after state to the target, and only the target", async () => {
		const { envs, transport } = await approved();
		const { io, writes } = memoryIO(envs);
		const run = await runItems(transport, "release", CTX, io);
		expect(run.ok).toBe(true);
		expect(writes.map((w) => [w.type, w.config])).toEqual([
			["prompt", "cfg_prod"],
			["approved_models", "cfg_prod"],
			["enforcement_policy", "cfg_prod"],
		]);
		expect(envs.cfg_prod.get(key("prompt", "support-assistant"))).toMatchObject({ version: "8.0.0" });
		expect(envs.cfg_prod.get(key("approved_models", "approved-models"))).toEqual(MODELS_AFTER);
		expect(run.log.map((l) => l.outcome)).toEqual(["applied", "applied", "applied"]);
	});

	it("is idempotent: a second release only re-pins the prompt and changes nothing else", async () => {
		const { envs, transport } = await approved();
		await runItems(transport, "release", CTX, memoryIO(envs).io);
		const { io, writes } = memoryIO(envs);
		const again = await runItems(transport, "release", CTX, io);
		expect(again.ok).toBe(true);
		expect(again.log.map((l) => l.outcome)).toEqual(["already", "already", "already"]);
		expect(writes.map((w) => w.type)).toEqual(["prompt"]);
		expect(envs.cfg_prod.get(key("prompt", "support-assistant"))).toMatchObject({ version: "8.0.0" });
	});

	it("rolls back to the before state", async () => {
		const { envs, transport } = await approved();
		await runItems(transport, "release", CTX, memoryIO(envs).io);
		const { io, writes } = memoryIO(envs);
		const run = await runItems(transport, "rollback", CTX, io);
		expect(run.ok).toBe(true);
		expect(writes.map((w) => w.snapshot)).toEqual(transport.items.map((i) => i.before));
		expect(envs.cfg_prod.get(key("prompt", "support-assistant"))).toMatchObject({ version: "7.0.0" });
		expect(envs.cfg_prod.get(key("approved_models", "approved-models"))).toEqual(MODELS_BEFORE);
		expect(envs.cfg_prod.get(key("enforcement_policy", "enforcement-overrides"))).toEqual({ overrides: {} });
	});

	it("writes nothing when the target was changed by other means", async () => {
		const { envs, transport } = await approved();
		envs.cfg_prod.set(key("approved_models", "approved-models"), { ...MODELS_BEFORE, models: ["gpt-4o"] });
		const { io, writes } = memoryIO(envs);
		const run = await runItems(transport, "release", CTX, io);
		expect(run).toMatchObject({ ok: false, code: "conflict" });
		expect(writes).toEqual([]);
		expect(run.log).toEqual([expect.objectContaining({ itemId: "i2", outcome: "conflict", code: "target_changed" })]);
	});

	it("stops at a failure, and a second run finishes from where it stopped", async () => {
		const { envs, transport } = await approved();
		const first = memoryIO(envs, key("approved_models", "approved-models"));
		const run = await runItems(transport, "release", CTX, first.io);
		expect(run).toMatchObject({ ok: false, code: "failed" });
		expect(run.log.map((l) => [l.itemId, l.outcome, l.code])).toEqual([
			["i1", "applied", "pinned"],
			["i2", "failed", "approved_models_invalid"],
		]);
		const second = memoryIO(envs);
		const finish = await runItems(transport, "release", CTX, second.io);
		expect(finish.ok).toBe(true);
		expect(finish.log.map((l) => l.outcome)).toEqual(["already", "applied", "applied"]);
	});

	it("compares settings whatever their order", () => {
		expect(sameState("approved_models", MODELS_AFTER, { ...MODELS_AFTER, models: [...MODELS_AFTER.models].reverse() })).toBe(true);
		expect(sameState("enforcement_policy", { overrides: { a: 1, b: 2 } }, { overrides: { b: 2, a: 1 } })).toBe(true);
		expect(sameState("prompt", PROMPT_V7, { ...PROMPT_V7, pinned: false })).toBe(true);
		const [plan] = planItems(transportOf([]).items, new Map(), "release");
		expect(plan).toBeUndefined();
	});
});

describe("impact", () => {
	const prices = [
		{ modelId: "claude-sonnet-4-5", provider: "anthropic", input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
		{ modelId: "claude-haiku-4-5", provider: "anthropic", input: 1, output: 5, cacheRead: 0, cacheWrite: 0 },
	] as never[];
	const vendorOf = (m: string) => (m.startsWith("claude") ? "anthropic" : m.startsWith("gpt") ? "openai" : "");

	it("prices moving the calls of a model leaving the list to the model joining it", () => {
		const use = [
			{ service: "contract-reviewer", model: "claude-sonnet-4-5", calls: 700, avgIn: 10_000, avgOut: 1_000, avgCost: 0 },
			{ service: "sales-email-drafter", model: "gpt-4o", calls: 500, avgIn: 800, avgOut: 300, avgCost: 0 },
		];
		const impact = approvedModelsImpact(MODELS_BEFORE, MODELS_AFTER, use, prices, vendorOf);
		expect(impact.approvalChanges).toEqual([{ model: "claude-sonnet-4-5", vendor: "anthropic", approvedBefore: true, approvedAfter: false, calls: 700 }]);
		expect(impact.whereUsed).toEqual([{ kind: "service", name: "contract-reviewer", calls: 700, detail: "claude-sonnet-4-5" }]);
		const [cost] = impact.cost!;
		expect(cost.replacement).toBe("claude-haiku-4-5");
		expect(cost.perCallBefore).toBeCloseTo(0.045);
		expect(cost.perCallAfter).toBeCloseTo(0.015);
		expect(cost.monthlyDelta).toBeCloseTo(((0.015 - 0.045) * 700 * 30) / 7);
	});
});

describe("prompt diff", () => {
	it("marks added and removed lines", () => {
		const { lines, truncated } = lineDiff("a\nb\nc", "a\nB\nc\nd");
		expect(truncated).toBe(false);
		expect(lines).toEqual([
			{ kind: "same", text: "a" },
			{ kind: "removed", text: "b" },
			{ kind: "added", text: "B" },
			{ kind: "same", text: "c" },
			{ kind: "added", text: "d" },
		]);
		expect(lineDiff("x\ny\nz", "x", 2).truncated).toBe(true);
	});
});
