import getMessage from "@/constants/messages";
import type { RefusalReason } from "../service";
import { labelPendingTemplates } from "./label";
import type { DigestNotice } from "./types";

// SHIELD: AI Defense — "Explain new patterns with AI": a person asked, so the
// analyst labels the environment's pending templates now. The answer always
// says what happened in a sentence, and when nothing could run, why and how
// to fix it: nothing fails silently.

export const REFUSAL_NOTICE: Record<RefusalReason, DigestNotice> = {
	disabled: "analyst_off",
	no_model: "no_model",
	budget: "budget",
	hourly_cap: "budget",
	plan_allowance: "plan_limit",
};

export type OnDemandResult = { ok: boolean; labeled: number; cached: number; message: string; notice: DigestNotice | null };

export async function labelOnDemand(scope: { organisationId: string; projectId: string; databaseConfigId: string }): Promise<OnDemandResult> {
	const m = getMessage();
	const out = await labelPendingTemplates(scope);
	if (out.status === "nothing") return { ok: true, labeled: 0, cached: 0, message: m.ANALYST_LOG_LABEL_NOTHING, notice: null };
	if (out.status === "refused") {
		const notice = REFUSAL_NOTICE[out.reason];
		return { ok: false, labeled: 0, cached: 0, message: m.ANALYST_LOG_NOTICES[notice], notice };
	}
	if (out.status === "failed") return { ok: false, labeled: 0, cached: 0, message: m.ANALYST_REQUEST_FAILED, notice: null };
	return { ok: true, labeled: out.labeled, cached: out.cached, message: m.ANALYST_LOG_LABEL_RESULT(out.labeled, out.cached), notice: null };
}
