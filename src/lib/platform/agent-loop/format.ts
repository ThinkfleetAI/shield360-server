import getMessage from "@/constants/messages";
import {
	asFiniteNumber,
	fillTemplate,
} from "@/lib/platform/generation-health/format";
import { AGENT_LOOP_THRESHOLD, type AgentLoopHit } from "./classify";

export { asFiniteNumber, fillTemplate };

export function agentLoopCountLine(count: number, eligible: number): string {
	const m = getMessage();
	const safeCount = asFiniteNumber(count);
	const safeEligible = asFiniteNumber(eligible);
	if (safeEligible <= 0) return m.AGENT_LOOP_TIP_NO_ELIGIBLE;
	if (safeCount <= 0) {
		return fillTemplate(m.AGENT_LOOP_TIP_NONE, { eligible: safeEligible });
	}
	return fillTemplate(m.AGENT_LOOP_TIP_COUNT, {
		count: safeCount,
		eligible: safeEligible,
	});
}

export function agentLoopBadgeTitle(hit: AgentLoopHit): string {
	return fillTemplate(getMessage().AGENT_LOOP_BADGE_TITLE, {
		tool: hit.toolName,
		count: asFiniteNumber(hit.count),
	});
}

export function agentLoopDetailLine(hit: AgentLoopHit): string {
	// SHIELD: tool spans (coding-agent tool calls among them) carry no token or
	// USD usage, so a loop of them has nothing to report as waste. Say what
	// repeated instead of "0 tokens / $0.0000 wasted".
	const tokens = Math.round(asFiniteNumber(hit.wastedTokens));
	const cost = asFiniteNumber(hit.wastedCost);
	if (tokens <= 0 && cost <= 0) {
		return fillTemplate(getMessage().AGENT_LOOP_DETAIL_NO_USAGE, {
			tool: hit.toolName,
			count: asFiniteNumber(hit.count),
		});
	}
	return fillTemplate(getMessage().AGENT_LOOP_DETAIL, {
		tool: hit.toolName,
		count: asFiniteNumber(hit.count),
		tokens: Math.round(asFiniteNumber(hit.wastedTokens)),
		cost: asFiniteNumber(hit.wastedCost).toFixed(4),
	});
}

export function agentLoopTipMeaning(): string {
	return fillTemplate(getMessage().AGENT_LOOP_TIP, {
		threshold: AGENT_LOOP_THRESHOLD,
	});
}
