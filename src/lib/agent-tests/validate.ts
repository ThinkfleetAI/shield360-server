import getMessage from "@/constants/messages";
import { parseSuiteYaml, type SuiteValidation } from "./config";
import { validateInRunner } from "./runner-client";

// Save-time validation: Shield360's allowlist first, then promptfoo's own
// config schema in the runner. The allowlist is the security boundary; the
// schema check makes sure promptfoo reads the suite the way Shield360 does.

export async function validateSuiteYaml(yaml: unknown, runnerCheck: typeof validateInRunner = validateInRunner): Promise<SuiteValidation> {
	const local = parseSuiteYaml(yaml);
	if (!local.ok) return local;
	let schema: Awaited<ReturnType<typeof validateInRunner>>;
	try {
		schema = await runnerCheck(local.config);
	} catch {
		// The runner could not be reached. The allowlist has already decided
		// what is safe; the run itself checks the schema again.
		return local;
	}
	if (schema && !schema.ok) {
		return { ok: false, issues: schema.issues.length ? schema.issues.map((issue) => getMessage().AGENT_TESTS_CONFIG_SCHEMA_ISSUE(issue)) : [getMessage().AGENT_TESTS_CONFIG_INVALID] };
	}
	return local;
}
