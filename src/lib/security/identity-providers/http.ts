import getMessage from "@/constants/messages";
import { NO_STORE } from "@/lib/platform/response-rules/http";
import { getRuleSet } from "@/lib/security/rules/store";
import type { DiscoveryProblem } from "./discovery";
import type { InputProblem } from "./model";

// SHIELD: identity-aware access — answers the identity provider routes share.
// Who may call them is the rules engine's rule (rulesCaller): reading needs
// collector.read, changing needs collector.manage and policies.manage (a
// provider is part of how Edge lets people into apps).

export function inputProblem(problem: InputProblem): Response {
	const m = getMessage();
	return Response.json({ err: m.IDP_PROBLEMS[problem] ?? m.MALFORMED_INPUTS, problem }, { status: 400, headers: NO_STORE });
}

export function discoveryProblem(problem: DiscoveryProblem): Response {
	const m = getMessage();
	return Response.json({ err: m.IDP_DISCOVERY_PROBLEMS[problem], problem: `discovery_${problem}` }, { status: 400, headers: NO_STORE });
}

/** How many enabled rules in force name each provider slug. */
export async function usage(databaseConfigId: string): Promise<Map<string, number>> {
	const stored = await getRuleSet(databaseConfigId);
	const out = new Map<string, number>();
	for (const r of stored.set.rules) {
		const ids = new Set([...(r.action.signIn?.providers ?? []), ...(r.source.kind === "identity" ? r.source.providers : [])]);
		ids.forEach((id) => out.set(id, (out.get(id) ?? 0) + 1));
	}
	return out;
}
