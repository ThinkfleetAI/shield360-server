"use client";

import AiControls from "@/components/(playground)/costs/ai-controls";

// SHIELD: entity cost guardrails — the unified AI Controls page: cost
// guardrails (budgets), per-entity data policies, and cost drill-down on one
// screen. "This agent can spend $500/month and cannot touch PII."
export default function AiControlsRoute() {
	return <AiControls />;
}
