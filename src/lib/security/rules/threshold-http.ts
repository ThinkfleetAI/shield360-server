import getMessage from "@/constants/messages";
import { NO_STORE } from "@/lib/platform/response-rules/http";
import { SECURITY_RULES_PATH } from "./view";

// SHIELD: one rules engine — what the old response-rule write routes answer:
// the rule set is the only writer of threshold rules, as it is of the old
// RASP and WAF custom rules (managed_by_rules_engine there too).

export const RULES_API_PATH = "/api/security/rules";

export function rulesEngineOwns(): Response {
	return Response.json({ err: getMessage().SR_THRESHOLD_MANAGED_BY_ENGINE, code: "managed_by_rules_engine", rulesPath: SECURITY_RULES_PATH, api: RULES_API_PATH }, { status: 409, headers: NO_STORE });
}
