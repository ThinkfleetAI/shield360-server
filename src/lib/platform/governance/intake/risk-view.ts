// SHIELD: AI intake — the risk view a reviewer starts from: what Shield360
// already observed about the asset a request names, and a suggested rating.
//
// Read from what the other governance views already build: the AI inventory
// (governance/inventory: seen in use, by how many people and machines, its
// status against the approved list, key hygiene), the last 30 days of the
// violations feed as the risk register reads it (risk/signals.ts: sensitive
// data, prompt injection and unapproved-model events that were not allowed
// through) and the asset's risk score (risk/score.ts). Counts only: never a
// person's or a machine's name.

import { normalizeVendor, vendorForTool } from "@/lib/platform/collector/ai-catalog";
import { assetDisplayName } from "@/lib/platform/governance/inventory/display";
import { modelKey, toolKey } from "@/lib/platform/governance/inventory/keys";
import type { InventoryAsset, InventoryReport, RiskRating } from "@/lib/platform/governance/inventory/types";
import type { ViolationSignal } from "@/lib/platform/governance/risk/rules";
import type { AssetScore } from "@/lib/platform/governance/risk/score";
import { assetKeyFor } from "./effects";
import type { IntakeRiskView, IntakeView } from "./types";

/** Kinds of data that are credentials or regulated identifiers: asking to send them to AI is never low risk. */
export const SENSITIVE_CATEGORIES = ["api_key", "private_key", "password", "connection_string", "token", "cloud_credential", "ssn", "payment_card", "iban"] as const;

const RANK: Record<RiskRating, number> = { low: 0, medium: 1, high: 2 };
const atLeast = (a: RiskRating, b: RiskRating): RiskRating => (RANK[a] >= RANK[b] ? a : b);

type Counts = { sensitive: number; injection: number; unapproved: number };

/** Events not allowed through, by category, attributed to the asset (as risk/rules.ts violationsByAsset attributes them). */
export function eventsFor(key: string | null, signals: ViolationSignal[]): Counts {
	const out: Counts = { sensitive: 0, injection: 0, unapproved: 0 };
	if (!key) return out;
	// A vendor's events are those of the tools it makes.
	const vendorId = key.startsWith("vendor:") ? key.slice(7) : "";
	for (const s of signals) {
		if (s.outcome === "allowed") continue;
		const hit = (!!s.tool && toolKey(s.tool) === key) || (!!s.model && modelKey(s.model) === key) || (!!vendorId && !!s.tool && normalizeVendor(vendorForTool(s.tool)) === vendorId);
		if (!hit) continue;
		if (s.category === "sensitive_data") out.sensitive += s.count;
		else if (s.category === "prompt_injection") out.injection += s.count;
		else if (s.category === "unapproved_model" || s.category === "ai_tool") out.unapproved += s.count;
	}
	return out;
}

/** Issues on the asset's own key, or for a vendor on every key of that vendor. */
function keyIssuesFor(asset: InventoryAsset | undefined, report: InventoryReport | null): number {
	if (!asset || !report) return 0;
	if (asset.type !== "vendor") return asset.findings.keyIssues?.length ?? 0;
	return report.assets.filter((a) => a.type === "api_key" && a.vendor === asset.vendor).reduce((n, a) => n + (a.findings.keyIssues?.length ?? 0), 0);
}

/**
 * The view, from inputs already read. `report`, `signals` or `score` null:
 * that input could not be read, and is named in `unavailable` by the caller.
 */
export function buildRiskView(
	request: Pick<IntakeView, "assetKey" | "assetType" | "name" | "vendor" | "dataCategories">,
	report: InventoryReport | null,
	signals: ViolationSignal[] | null,
	score: AssetScore | null,
	unavailable: string[] = []
): IntakeRiskView {
	const key = assetKeyFor(request);
	const asset = key && report ? report.assets.find((a) => a.key === key) : undefined;
	const events = eventsFor(key, signals ?? []);
	const keyIssues = keyIssuesFor(asset, report);
	const reasons: string[] = [];
	let rating: RiskRating = score?.level ?? "low";
	if (score && score.level !== "low") reasons.push(`score_${score.level}`);
	const raise = (to: RiskRating, reason: string) => {
		rating = atLeast(rating, to);
		reasons.push(reason);
	};
	if (asset?.status === "rejected") raise("high", "previously_rejected");
	if (asset && asset.approval === "not_approved") raise("medium", "outside_approved_list");
	if (events.sensitive > 0) raise("medium", "sensitive_data_events");
	if (events.injection > 0) raise("medium", "injection_events");
	if (keyIssues > 0) raise("medium", "key_issues");
	const sensitiveKinds = request.dataCategories.filter((c) => (SENSITIVE_CATEGORIES as readonly string[]).includes(c));
	if (sensitiveKinds.length) raise(sensitiveKinds.length >= 2 || events.sensitive > 0 ? "high" : "medium", "sensitive_categories");
	else if (request.dataCategories.length) raise("medium", "personal_data");
	if (!asset) reasons.push("not_seen");

	return {
		assetKey: key,
		assetName: asset ? assetDisplayName(asset) : null,
		known: !!asset,
		inUse: !!asset?.active,
		lookbackDays: report?.lookbackDays ?? 0,
		people: asset ? Math.max(asset.people.length, asset.reportedUsers) : 0,
		machines: asset?.machines.length ?? 0,
		firstSeen: asset?.firstSeen ?? null,
		lastSeen: asset?.lastSeen ?? null,
		status: asset?.status ?? null,
		approval: asset?.approval ?? null,
		policyEnabled: !!report?.policyEnabled,
		sensitiveDataEvents: events.sensitive,
		injectionEvents: events.injection,
		unapprovedModelEvents: events.unapproved,
		keyIssues,
		score: score?.score ?? null,
		scoreLevel: score?.level ?? null,
		suggestedRating: rating,
		reasons: Array.from(new Set(reasons)),
		unavailable,
	};
}

/** Reads the inputs for one request and builds its view. Each input that fails is named, and the view is built without it. */
export async function readRiskView(tenantId: string, request: IntakeView, now = new Date()): Promise<IntakeRiskView> {
	const [{ getInventory }, { readViolationSignals }, { scoreInventory }] = await Promise.all([
		import("@/lib/platform/governance/inventory"),
		import("@/lib/platform/governance/risk/signals"),
		import("@/lib/platform/governance/risk"),
	]);
	const unavailable: string[] = [];
	const [report, signals] = await Promise.all([
		getInventory(tenantId, now).catch(() => {
			unavailable.push("inventory");
			return null;
		}),
		readViolationSignals(tenantId, now)
			.then((r) => {
				if (r.unavailable.length) unavailable.push("violations");
				return r.signals;
			})
			.catch(() => {
				unavailable.push("violations");
				return null;
			}),
	]);
	const key = assetKeyFor(request);
	const asset = key && report ? report.assets.find((a) => a.key === key) : undefined;
	const score = asset
		? await scoreInventory(tenantId, [asset], now)
				.then((s) => s.scores.get(asset.key) ?? null)
				.catch(() => {
					unavailable.push("score");
					return null;
				})
		: null;
	return buildRiskView(request, report, signals, score, unavailable);
}
