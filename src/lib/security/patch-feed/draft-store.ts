import { randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import { recordAuditEvent } from "@/lib/audit/route";
import { consoleLog } from "@/utils/log";
import { DRAFT_MODEL, DRAFT_SCHEMA, DRAFT_SYSTEM, draftBrief, parseDraft } from "./draft";
import { corazaRunner, runDraftTests, type CorazaRun, type DraftTests } from "./draft-tests";
import { getEdgeRulePacks, getSdkPatchRules } from "./effective";
import { readExposures } from "./exposure-read";
import {
	advisoryText,
	answerJson,
	canDraft,
	checkDelivered,
	conflictOf,
	cveOf,
	deliverable,
	MAX_APPROVED_PER_ENVIRONMENT,
	MAX_DRAFTS_PER_ENVIRONMENT,
	type Conflict,
	type DeliveredPack,
	type DraftRequest,
	type DraftStatus,
} from "./org-draft";
import { environmentPatches, forgetEnvironmentPatches } from "./org-patches";
import { COMPILED_MODEL, compiledCandidate, type CompiledRequest } from "./compiled-candidate";
import type { SdkPatchRule } from "./types";

// SHIELD: virtual patching — "Draft a patch" on the Known CVEs screen, for
// one advisory of the current environment that has no virtual patch:
//
//   draft    the environment's model (the AI analyst's: Chat Settings, or
//            the platform's in the cloud, within the plan's AI allowance) is
//            given only our own record of the advisory (org-draft.ts
//            advisoryText) and, if pasted, a PoC request with its
//            credentials redacted, fenced as untrusted data (draft.ts). The
//            answer is accepted only through parseDraft (the feed's own
//            validation, monitor-first), made into the patch as delivered
//            (org-draft.ts deliverable), tested (draft-tests.ts) and stored;
//            a refused answer is stored too, with its reason, so the
//            reviewer sees why. The PoC is never stored.
//   approve  a draft whose tests passed becomes the environment's own patch
//            (org-patches.ts): never the global signed feed, never another
//            environment. Nothing is switched on: Protect does that.
//   compiled a pack compiled from a public nuclei exploit template
//            (createCompiledDraft below) is stored as a draft too, once the
//            Coraza pack tests passed or failed on this server; it is
//            approved, rejected and deleted like any other.
//   reject   kept for the record until deleted.
//   delete   removes a draft; an approved one is withdrawn with it.
//
// Every step is audited (virtual_patch.draft.*), with ids and outcomes only:
// never the PoC, the advisory text or the model's answer.

export const MAX_RAW_ANSWER = 20_000;
const MODEL_TIMEOUT_MS = 90_000;
const MAX_OUTPUT_TOKENS = 8_000;

export type DraftContext = { organisationId: string; databaseConfigId: string; projectId: string; userId: string | null };

export type DraftCompletion = (request: { system: string; prompt: string }) => Promise<{ text: string; model: string; tokens: number }>;
export type CompletionRefusal = "no_model" | "plan_allowance";

/** The stored draft as the screen shows it. */
export type DraftView = {
	id: string;
	advisory: string;
	cve: string;
	status: DraftStatus;
	notes: string;
	requestShaped: boolean;
	edgePack: DeliveredPack | null;
	sdkRule: SdkPatchRule | null;
	tests: DraftTests | null;
	error: string | null;
	model: string;
	/** The model's answer as text (escaped by the screen, never rendered as markup). */
	rawAnswer: string;
	pocProvided: boolean;
	createdAt: string;
	decidedAt: string | null;
	/** Whether it may be approved now (a pending draft whose tests passed). */
	approvable: boolean;
};

type Row = {
	id: string;
	advisory: string;
	cve: string;
	status: string;
	notes: string;
	requestShaped: boolean;
	edgePack: unknown;
	sdkRule: unknown;
	tests: unknown;
	error: string | null;
	model: string;
	rawAnswer: string;
	pocProvided: boolean;
	createdAt: Date;
	decidedAt: Date | null;
};

const testsOf = (raw: unknown): DraftTests | null => (raw && typeof raw === "object" && "passed" in raw && "engine" in raw ? (raw as DraftTests) : null);

export function viewOf(row: Row): DraftView {
	const tests = testsOf(row.tests);
	const status = (["draft", "approved", "rejected"].includes(row.status) ? row.status : "rejected") as DraftStatus;
	return {
		id: row.id,
		advisory: row.advisory,
		cve: row.cve,
		status,
		notes: row.notes,
		requestShaped: row.requestShaped,
		edgePack: (row.edgePack as DeliveredPack | null) ?? null,
		sdkRule: (row.sdkRule as SdkPatchRule | null) ?? null,
		tests,
		error: row.error,
		model: row.model,
		rawAnswer: row.rawAnswer,
		pocProvided: row.pocProvided,
		createdAt: row.createdAt.toISOString(),
		decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
		approvable: status === "draft" && !row.error && !!tests?.passed,
	};
}

async function audit(ctx: DraftContext, action: string, draftId: string, detail: Record<string, unknown>) {
	await recordAuditEvent({
		action,
		category: "change",
		targetType: "virtual_patch_draft",
		targetId: draftId,
		metadata: { tenantId: ctx.databaseConfigId, projectId: ctx.projectId, ...detail },
	}).catch(() => undefined);
}

/**
 * The environment's model as a completion, or why there is none: the AI
 * analyst's model and plan allowance (usage on Shield360's own model counts
 * against the plan). On Anthropic the drafting model (DRAFT_MODEL) is used;
 * any other provider drafts with the model configured for it.
 */
export async function environmentDraftCompletion(organisationId: string, databaseConfigId: string): Promise<DraftCompletion | { refused: CompletionRefusal }> {
	const [{ resolveAnalystModel }, { checkPlatformAiAllowance, recordPlatformAiUsage }] = await Promise.all([import("@/lib/platform/analyst/model"), import("@/lib/billing/fair-use")]);
	const configured = await resolveAnalystModel(databaseConfigId);
	if (!configured) return { refused: "no_model" };
	if (configured.managed && (await checkPlatformAiAllowance(organisationId, "analyst"))) return { refused: "plan_allowance" };
	const modelId = configured.provider === "anthropic" ? DRAFT_MODEL : configured.model;
	return async ({ system, prompt }) => {
		const [{ generateText }, { getModelInstance }] = await Promise.all([import("ai"), import("@/lib/platform/chat/stream")]);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS);
		try {
			const res = await generateText({ model: getModelInstance(configured.provider, configured.apiKey, modelId), system, prompt, maxOutputTokens: MAX_OUTPUT_TOKENS, abortSignal: controller.signal });
			const tokens = (res.usage?.inputTokens ?? 0) + (res.usage?.outputTokens ?? 0);
			if (configured.managed) void recordPlatformAiUsage(organisationId, { tokens });
			return { text: res.text ?? "", model: modelId, tokens };
		} finally {
			clearTimeout(timer);
		}
	};
}

/** The system prompt with the answer's shape: providers without structured outputs are asked for the JSON alone. */
export const DRAFT_SYSTEM_WITH_SCHEMA = `${DRAFT_SYSTEM}\nAnswer with one JSON object and nothing else, matching this JSON schema: ${JSON.stringify(DRAFT_SCHEMA)}`;

export type CreateOutcome =
	| { kind: "not_affected" }
	| { kind: "not_draftable" }
	| { kind: "too_many" }
	| { kind: "refused"; reason: CompletionRefusal }
	| { kind: "model_failed" }
	| { kind: "done"; draft: DraftView };

export type CreateDeps = { completion?: DraftCompletion | { refused: CompletionRefusal }; coraza?: CorazaRun | null; now?: Date };

/** Summaries our import holds for the advisory and its aliases. */
async function summariesFor(ids: string[]): Promise<string[]> {
	const rows = await prisma.knownCveAdvisory
		.findMany({ where: { OR: [{ advisoryId: { in: ids } }, { aliases: { hasSome: ids } }] }, select: { summary: true }, take: 10 })
		.catch(() => [] as { summary: string }[]);
	return rows.map((r) => r.summary);
}

/** Drafts a patch for one advisory of the environment and stores it. */
export async function createDraft(ctx: DraftContext, input: DraftRequest, deps: CreateDeps = {}): Promise<CreateOutcome> {
	const now = deps.now ?? new Date();
	const list = await readExposures(ctx.databaseConfigId, now);
	const exposure = list.exposures.find((e) => e.advisory === input.advisory);
	if (!exposure) return { kind: "not_affected" };
	const cve = cveOf(exposure);
	if (!cve || !canDraft(exposure)) return { kind: "not_draftable" };
	if ((await prisma.virtualPatchDraft.count({ where: { databaseConfigId: ctx.databaseConfigId } })) >= MAX_DRAFTS_PER_ENVIRONMENT) return { kind: "too_many" };

	const completion = deps.completion ?? (await environmentDraftCompletion(ctx.organisationId, ctx.databaseConfigId));
	if ("refused" in completion) return { kind: "refused", reason: completion.refused };
	const description = advisoryText(exposure, await summariesFor([exposure.advisory, ...exposure.aliases]));
	const brief = draftBrief({ cve, description, ...(input.poc ? { poc: input.poc } : {}) }, randomBytes(12).toString("hex"));
	let answer: { text: string; model: string };
	try {
		answer = await completion({ system: DRAFT_SYSTEM_WITH_SCHEMA, prompt: brief });
	} catch (err) {
		consoleLog(`Known CVEs draft: the model call failed (${err instanceof Error ? err.name : "error"})`);
		await audit(ctx, "virtual_patch.draft.create", "", { advisory: exposure.advisory, cve, outcome: "error", reason: "model_failed" });
		return { kind: "model_failed" };
	}

	const slug = randomBytes(4).toString("hex");
	const parsed = parseDraft(answerJson(answer.text), cve);
	let error: string | null = parsed.ok ? null : parsed.error;
	let edgePack: DeliveredPack | null = null;
	let sdkRule: SdkPatchRule | null = null;
	let tests: DraftTests | null = null;
	if (parsed.ok) {
		const delivered = deliverable(parsed.draft, slug);
		const checked = checkDelivered(delivered.edgePack, delivered.sdkRule);
		if (!checked.ok) error = checked.error;
		else {
			edgePack = checked.edgePack;
			sdkRule = checked.sdkRule;
			const env = await environmentPatches(ctx.databaseConfigId);
			const conflict = conflictOf(
				edgePack,
				sdkRule,
				[...getEdgeRulePacks(), ...env.flatMap((p) => (p.pack ? [p.pack] : []))],
				[...getSdkPatchRules(), ...env.flatMap((p) => (p.rule ? [p.rule] : []))]
			);
			if (conflict) error = `conflict.${conflict}`;
			tests = await runDraftTests({ edgePack, sdkRule }, deps.coraza === undefined ? corazaRunner() : deps.coraza, now);
		}
	}
	const row = await prisma.virtualPatchDraft.create({
		data: {
			databaseConfigId: ctx.databaseConfigId,
			advisory: exposure.advisory,
			cve,
			slug,
			status: "draft",
			notes: parsed.ok ? parsed.draft.notes : "",
			requestShaped: parsed.ok ? parsed.draft.requestShaped : false,
			edgePack: (edgePack ?? undefined) as object | undefined,
			sdkRule: (sdkRule ?? undefined) as object | undefined,
			tests: (tests ?? {}) as object,
			error,
			model: answer.model.slice(0, 100),
			rawAnswer: answer.text.slice(0, MAX_RAW_ANSWER),
			pocProvided: !!input.poc,
			createdByUserId: ctx.userId,
		},
	});
	await audit(ctx, "virtual_patch.draft.create", row.id, {
		advisory: exposure.advisory,
		cve,
		model: row.model,
		error: error ?? "none",
		edgePack: !!edgePack,
		sdkRule: !!sdkRule,
		testsPassed: !!tests?.passed,
		testEngine: tests?.engine ?? "none",
		pocProvided: !!input.poc,
	});
	return { kind: "done", draft: viewOf(row as Row) };
}

/** The environment's drafts, newest first (one advisory's, when named). */
export async function listDrafts(databaseConfigId: string, advisory?: string): Promise<DraftView[]> {
	const rows = await prisma.virtualPatchDraft.findMany({
		where: { databaseConfigId, ...(advisory ? { advisory } : {}) },
		orderBy: { createdAt: "desc" },
		take: 50,
	});
	return (rows as Row[]).map(viewOf);
}

export type DecideOutcome =
	| { kind: "not_found" }
	| { kind: "edge_forbidden" }
	| { kind: "not_pending" }
	| { kind: "not_approvable" }
	| { kind: "already_approved" }
	| { kind: "too_many_approved" }
	| { kind: "conflict"; conflict: Conflict }
	| { kind: "done"; draft: DraftView };

async function own(ctx: DraftContext, id: string): Promise<Row | null> {
	// The environment is always part of the lookup: an id from another environment is not found.
	return (await prisma.virtualPatchDraft.findFirst({ where: { id, databaseConfigId: ctx.databaseConfigId } })) as Row | null;
}

/** Approves or rejects a pending draft of the environment. Approving an Edge pack needs Edge management too (`allowEdge`), as Protect at Edge does. */
export async function decideDraft(ctx: DraftContext, id: string, decision: "approve" | "reject", options: { allowEdge: boolean }, now = new Date()): Promise<DecideOutcome> {
	const row = await own(ctx, id);
	if (!row) return { kind: "not_found" };
	if (row.status !== "draft") return { kind: "not_pending" };
	if (decision === "approve") {
		if (row.edgePack && !options.allowEdge) return { kind: "edge_forbidden" };
		const view = viewOf(row);
		if (!view.approvable) return { kind: "not_approvable" };
		const checked = checkDelivered(row.edgePack, row.sdkRule);
		if (!checked.ok) return { kind: "not_approvable" };
		const approved = await prisma.virtualPatchDraft.findMany({ where: { databaseConfigId: ctx.databaseConfigId, status: "approved" }, select: { advisory: true }, take: MAX_APPROVED_PER_ENVIRONMENT + 1 });
		if (approved.some((a) => a.advisory === row.advisory)) return { kind: "already_approved" };
		if (approved.length >= MAX_APPROVED_PER_ENVIRONMENT) return { kind: "too_many_approved" };
		forgetEnvironmentPatches(ctx.databaseConfigId);
		const env = await environmentPatches(ctx.databaseConfigId);
		const conflict = conflictOf(
			checked.edgePack,
			checked.sdkRule,
			[...getEdgeRulePacks(), ...env.flatMap((p) => (p.pack ? [p.pack] : []))],
			[...getSdkPatchRules(), ...env.flatMap((p) => (p.rule ? [p.rule] : []))]
		);
		if (conflict) return { kind: "conflict", conflict };
	}
	const status = decision === "approve" ? "approved" : "rejected";
	// Only a draft still pending is decided: two decisions at once cannot both win.
	const { count } = await prisma.virtualPatchDraft.updateMany({ where: { id, databaseConfigId: ctx.databaseConfigId, status: "draft" }, data: { status, decidedByUserId: ctx.userId, decidedAt: now } });
	if (!count) return { kind: "not_pending" };
	forgetEnvironmentPatches(ctx.databaseConfigId);
	await audit(ctx, `virtual_patch.draft.${decision}`, id, { advisory: row.advisory, cve: row.cve, edgePack: !!row.edgePack, sdkRule: !!row.sdkRule });
	return { kind: "done", draft: viewOf({ ...row, status, decidedAt: now }) };
}

/** Deletes a draft of the environment; an approved one is withdrawn (its patch leaves exposure matching, Edge and the SDKs). */
export async function deleteDraft(ctx: DraftContext, id: string): Promise<{ kind: "not_found" } | { kind: "done"; withdrawn: boolean }> {
	const row = await own(ctx, id);
	if (!row) return { kind: "not_found" };
	const { count } = await prisma.virtualPatchDraft.deleteMany({ where: { id, databaseConfigId: ctx.databaseConfigId } });
	if (!count) return { kind: "not_found" };
	forgetEnvironmentPatches(ctx.databaseConfigId);
	const withdrawn = row.status === "approved";
	await audit(ctx, "virtual_patch.draft.delete", id, { advisory: row.advisory, cve: row.cve, status: row.status, withdrawn });
	return { kind: "done", withdrawn };
}

// SHIELD: virtual patching — a pack compiled from a public nuclei exploit
// template (compiled-candidate.ts), added as a draft of this environment.
// Only the Coraza pack tests count here: a server without the pack test
// binary (SHIELD360_PACKTEST_BIN) stores nothing.

export type CompiledOutcome =
	| { kind: "not_affected" }
	| { kind: "not_draftable" }
	| { kind: "too_many" }
	| { kind: "invalid"; error: string }
	| { kind: "validator_unavailable" }
	| { kind: "done"; draft: DraftView };

/** Checks, re-numbers, tests in Coraza and stores a compiled pack as a draft for one advisory of the environment. */
export async function createCompiledDraft(ctx: DraftContext, input: CompiledRequest, deps: { coraza?: CorazaRun | null; now?: Date } = {}): Promise<CompiledOutcome> {
	const now = deps.now ?? new Date();
	const list = await readExposures(ctx.databaseConfigId, now);
	const exposure = list.exposures.find((e) => e.advisory === input.advisory);
	if (!exposure) return { kind: "not_affected" };
	const cve = cveOf(exposure);
	if (!cve || !canDraft(exposure)) return { kind: "not_draftable" };
	if ((await prisma.virtualPatchDraft.count({ where: { databaseConfigId: ctx.databaseConfigId } })) >= MAX_DRAFTS_PER_ENVIRONMENT) return { kind: "too_many" };
	const coraza = deps.coraza === undefined ? corazaRunner() : deps.coraza;
	if (!coraza) return { kind: "validator_unavailable" };

	const env = await environmentPatches(ctx.databaseConfigId);
	const inForce = [...getEdgeRulePacks(), ...env.flatMap((p) => (p.pack ? [p.pack] : []))];
	// Pending drafts hold their ids too, so two drafts never share a block.
	const pending = await prisma.virtualPatchDraft.findMany({ where: { databaseConfigId: ctx.databaseConfigId, status: "draft" }, select: { edgePack: true }, take: MAX_DRAFTS_PER_ENVIRONMENT });
	const taken = [
		...inForce,
		...pending.flatMap((d) => {
			const rules = (d.edgePack as { rules?: unknown } | null)?.rules;
			return Array.isArray(rules) ? [{ rules: rules.filter((r): r is string => typeof r === "string") }] : [];
		}),
	];
	const slug = randomBytes(4).toString("hex");
	const candidate = compiledCandidate(input.pack, cve, slug, taken);
	if (!candidate.ok) return { kind: "invalid", error: candidate.error };
	const conflict = conflictOf(candidate.pack, null, inForce, []);
	if (conflict) return { kind: "invalid", error: `conflict.${conflict}` };
	const tests = await runDraftTests({ edgePack: candidate.pack, sdkRule: null }, coraza, now);
	// The preview is never enough for a compiled pack: Coraza must have run.
	if (tests.engine !== "coraza") return { kind: "validator_unavailable" };

	const row = await prisma.virtualPatchDraft.create({
		data: {
			databaseConfigId: ctx.databaseConfigId,
			advisory: exposure.advisory,
			cve,
			slug,
			status: "draft",
			notes: candidate.template ?? "",
			requestShaped: true,
			edgePack: candidate.pack as object,
			tests: tests as object,
			error: null,
			model: COMPILED_MODEL,
			rawAnswer: "",
			pocProvided: false,
			createdByUserId: ctx.userId,
		},
	});
	await audit(ctx, "virtual_patch.draft.create", row.id, {
		advisory: exposure.advisory,
		cve,
		model: COMPILED_MODEL,
		source: "nuclei",
		template: candidate.template ?? "none",
		error: "none",
		edgePack: true,
		sdkRule: false,
		testsPassed: tests.passed,
		testEngine: tests.engine,
		pocProvided: false,
	});
	return { kind: "done", draft: viewOf(row as Row) };
}
