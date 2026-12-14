import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { isAttributeName } from "./engine";
import { FlagError } from "./errors";
import { bonferroni, meanInterval, twoProportionTest, welchTest, wilsonInterval } from "./stats";
import { audit, fieldsOf, findRow } from "./store";
import {
	EXPERIMENT_LIMITS,
	EXPERIMENT_METRIC_KINDS,
	isRateMetric,
	type ExperimentArm,
	type ExperimentMetric,
	type ExperimentMetricKind,
	type ExperimentResult,
	type ExperimentView,
} from "./types";
import { experimentAggregates, type ArmAggregate, type VariantDeps } from "./variants";

// SHIELD: feature flags — experiments. An experiment compares a flag's
// variations on one primary metric over the time it runs, from the spans
// stamped with shield360.flag.<key> (variants.ts), each variation against the
// control: a two-proportion z-test for rates (conversion, error rate), Welch's
// t-test for means (cost per call, latency, a numeric span attribute). The
// methods and their assumptions are in stats.ts. Below the minimum sample in
// any arm — or, for a rate, fewer than 5 successes or failures — the result
// says "insufficient data" and gives no p-value.

type Row = {
	id: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	flagId: string;
	name: string;
	hypothesis: string;
	metric: unknown;
	controlVariation: string;
	minSample: number;
	status: string;
	startedAt: Date;
	stoppedAt: Date | null;
	createdByUserId: string;
	flag?: { key: string; variations?: unknown } | null;
};

export type ExperimentScope = { organisationId: string; projectId: string; databaseConfigId: string; userId: string };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const EVALUATION_NAME = /^[A-Za-z0-9_. -]{1,64}$/;
export const ALPHA = 0.05;

const DEFAULT_DIRECTION: Record<ExperimentMetricKind, "increase" | "decrease"> = {
	conversion_evaluation: "increase",
	conversion_attribute: "increase",
	cost: "decrease",
	latency: "decrease",
	error_rate: "decrease",
	attribute: "increase",
};

function bad(message: string, path: string): never {
	throw new FlagError(message, 400, { code: "experiment_invalid", path });
}

export function parseMetric(raw: unknown): ExperimentMetric {
	const m = getMessage();
	if (!isRecord(raw) || !(EXPERIMENT_METRIC_KINDS as readonly string[]).includes(String(raw.kind))) bad(m.FLAG_EXPERIMENT_METRIC_INVALID, "metric.kind");
	const kind = raw.kind as ExperimentMetricKind;
	const direction = raw.direction === undefined ? DEFAULT_DIRECTION[kind] : raw.direction;
	if (direction !== "increase" && direction !== "decrease") bad(m.FLAG_EXPERIMENT_METRIC_INVALID, "metric.direction");
	const metric: ExperimentMetric = { kind, direction };
	if (kind === "conversion_evaluation" && raw.evaluation !== undefined && raw.evaluation !== "") {
		if (typeof raw.evaluation !== "string" || !EVALUATION_NAME.test(raw.evaluation)) bad(m.FLAG_EXPERIMENT_METRIC_INVALID, "metric.evaluation");
		metric.evaluation = raw.evaluation;
	}
	if (kind === "conversion_attribute" || kind === "attribute") {
		if (!isAttributeName(raw.attribute)) bad(m.FLAG_EXPERIMENT_ATTRIBUTE_INVALID, "metric.attribute");
		metric.attribute = raw.attribute as string;
	}
	if (kind === "conversion_attribute") {
		if (typeof raw.value !== "string" || !raw.value || raw.value.length > 200) bad(m.FLAG_EXPERIMENT_VALUE_INVALID, "metric.value");
		metric.value = raw.value;
	}
	return metric;
}

async function viewsOf(rows: Row[]): Promise<ExperimentView[]> {
	const ids = Array.from(new Set(rows.map((r) => r.createdByUserId)));
	const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }) : [];
	const email = new Map(users.map((u) => [u.id, u.email]));
	return rows.map((r) => ({
		id: r.id,
		flagId: r.flagId,
		flagKey: r.flag?.key ?? "",
		name: r.name,
		hypothesis: r.hypothesis,
		metric: r.metric as ExperimentMetric,
		controlVariation: r.controlVariation,
		minSample: r.minSample,
		status: r.status === "stopped" ? "stopped" : "running",
		startedAt: r.startedAt.toISOString(),
		stoppedAt: r.stoppedAt ? r.stoppedAt.toISOString() : null,
		createdBy: email.get(r.createdByUserId) ?? null,
	}));
}

export async function listExperiments(databaseConfigId: string): Promise<ExperimentView[]> {
	const rows = (await prisma.featureFlagExperiment.findMany({
		where: { databaseConfigId },
		orderBy: { startedAt: "desc" },
		take: 200,
		include: { flag: { select: { key: true } } },
	})) as Row[];
	return viewsOf(rows);
}

export async function createExperiment(scope: ExperimentScope, body: unknown, now = new Date()): Promise<ExperimentView> {
	const m = getMessage();
	if (!isRecord(body)) throw new FlagError(m.MALFORMED_INPUTS, 400);
	const allowed = new Set(["flagId", "name", "hypothesis", "metric", "controlVariation", "minSample"]);
	const unknown = Object.keys(body).find((k) => !allowed.has(k));
	if (unknown) throw new FlagError(m.FLAG_ERRORS.unknown_field, 400, { code: "unknown_field", path: unknown });
	const flag = await findRow(scope.databaseConfigId, String(body.flagId ?? ""));
	const variations = fieldsOf(flag).variations.map((v) => v.key);
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name || name.length > 120) bad(m.FLAG_ERRORS.name_required, "name");
	const hypothesis = body.hypothesis === undefined ? "" : body.hypothesis;
	if (typeof hypothesis !== "string" || hypothesis.trim().length > EXPERIMENT_LIMITS.hypothesisLength) bad(m.FLAG_ERRORS.too_long, "hypothesis");
	const metric = parseMetric(body.metric);
	const control = body.controlVariation;
	if (typeof control !== "string" || !variations.includes(control)) bad(m.FLAG_ERRORS.variation_unknown, "controlVariation");
	const minSample = body.minSample === undefined ? EXPERIMENT_LIMITS.minSampleDefault : body.minSample;
	if (typeof minSample !== "number" || !Number.isInteger(minSample) || minSample < EXPERIMENT_LIMITS.minSampleFloor || minSample > 1_000_000) bad(m.FLAG_EXPERIMENT_MIN_SAMPLE_INVALID, "minSample");
	if ((await prisma.featureFlagExperiment.count({ where: { flagId: flag.id, status: "running" } })) >= EXPERIMENT_LIMITS.perFlag) throw new FlagError(m.FLAG_EXPERIMENT_TOO_MANY, 400);
	const row = (await prisma.featureFlagExperiment.create({
		data: {
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			databaseConfigId: scope.databaseConfigId,
			flagId: flag.id,
			name,
			hypothesis: (hypothesis as string).trim(),
			metric: metric as unknown as Prisma.InputJsonValue,
			controlVariation: control as string,
			minSample: minSample as number,
			status: "running",
			startedAt: now,
			createdByUserId: scope.userId,
		},
		include: { flag: { select: { key: true } } },
	})) as Row;
	await audit("feature-flag.experiment.create", scope, flag.id, { key: flag.key, experiment: row.id, metric: metric.kind });
	return (await viewsOf([row]))[0];
}

async function findExperiment(databaseConfigId: string, id: string): Promise<Row> {
	if (!ID.test(id)) throw new FlagError(getMessage().FLAG_EXPERIMENT_NOT_FOUND, 404);
	const row = (await prisma.featureFlagExperiment.findFirst({ where: { id, databaseConfigId }, include: { flag: { select: { key: true, variations: true } } } })) as Row | null;
	if (!row) throw new FlagError(getMessage().FLAG_EXPERIMENT_NOT_FOUND, 404);
	return row;
}

export async function stopExperiment(scope: ExperimentScope, id: string, now = new Date()): Promise<ExperimentView> {
	const m = getMessage();
	const row = await findExperiment(scope.databaseConfigId, id);
	if (row.status === "stopped") throw new FlagError(m.FLAG_EXPERIMENT_STOPPED, 409);
	await prisma.featureFlagExperiment.updateMany({ where: { id: row.id, databaseConfigId: scope.databaseConfigId, status: "running" }, data: { status: "stopped", stoppedAt: now } });
	await audit("feature-flag.experiment.stop", scope, row.flagId, { key: row.flag?.key ?? "", experiment: row.id });
	return (await viewsOf([{ ...row, status: "stopped", stoppedAt: now }]))[0];
}

/** Each arm against the control. Pure: the aggregates in, the result out. */
export function analyse(metric: ExperimentMetric, control: string, minSample: number, aggregates: ArmAggregate[], variations: string[], alpha = ALPHA): { test: ExperimentResult["test"]; arms: ExperimentArm[]; sufficient: boolean } {
	const rate = isRateMetric(metric.kind);
	const by = new Map(aggregates.map((a) => [a.variation, a]));
	const order = [control, ...variations.filter((v) => v !== control)];
	const comparisons = Math.max(1, order.length - 1);
	const level = bonferroni(alpha, comparisons);
	const enough = (a: ArmAggregate | undefined) => {
		if (!a || a.n < minSample) return false;
		if (!rate) return a.n > 1;
		const s = a.successes ?? 0;
		return s >= 5 && a.n - s >= 5;
	};
	const base = by.get(control);
	const arms: ExperimentArm[] = order.map((variation) => {
		const a = by.get(variation);
		const n = a?.n ?? 0;
		const sufficient = enough(a);
		const estimate = !a || !n ? null : rate ? (a.successes ?? 0) / n : (a.mean ?? 0);
		const ci = !a || !n ? null : rate ? wilsonInterval(a.successes ?? 0, n, alpha) : meanInterval({ n, mean: a.mean ?? 0, variance: a.variance ?? 0 }, alpha);
		const arm: ExperimentArm = { variation, n, estimate, ci, difference: null, differenceCi: null, pValue: null, significant: false, better: null, sufficient };
		if (variation === control || !sufficient || !enough(base) || !a || !base) return arm;
		const test = rate
			? twoProportionTest({ n: base.n, successes: base.successes ?? 0 }, { n: a.n, successes: a.successes ?? 0 }, level)
			: welchTest({ n: base.n, mean: base.mean ?? 0, variance: base.variance ?? 0 }, { n: a.n, mean: a.mean ?? 0, variance: a.variance ?? 0 }, level);
		if (!test) return arm;
		const significant = test.pValue < level;
		return {
			...arm,
			difference: test.difference,
			differenceCi: test.ci,
			pValue: test.pValue,
			significant,
			better: significant ? (metric.direction === "increase" ? test.difference > 0 : test.difference < 0) : null,
		};
	});
	return { test: rate ? "two_proportion_z" : "welch_t", arms, sufficient: arms.every((a) => a.sufficient) };
}

/** An experiment's result now: its window is when it started until it stopped (or now), at most 90 days. */
export async function experimentResult(scope: ExperimentScope, id: string, now = new Date(), deps: VariantDeps = {}): Promise<ExperimentResult> {
	const row = await findExperiment(scope.databaseConfigId, id);
	const [view] = await viewsOf([row]);
	const to = row.stoppedAt ?? now;
	const earliest = to.getTime() - EXPERIMENT_LIMITS.maxDays * 86_400_000;
	const from = new Date(Math.max(row.startedAt.getTime(), earliest));
	const variations = (Array.isArray(row.flag?.variations) ? (row.flag!.variations as { key?: unknown }[]) : []).map((v) => String(v?.key ?? "")).filter(Boolean);
	const aggregates = await experimentAggregates(scope.databaseConfigId, row.flag?.key ?? "", view.metric, { from, to }, deps);
	const known = variations.length ? variations : aggregates.map((a) => a.variation);
	const analysed = analyse(view.metric, row.controlVariation, row.minSample, aggregates, known);
	return { experiment: view, alpha: ALPHA, from: from.toISOString(), to: to.toISOString(), ...analysed };
}
