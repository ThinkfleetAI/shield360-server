import getMessage from "@/constants/messages";
import type { CheckKind } from "../types";
import { AUDITOR_CHECKS } from "./auditor";
import { CLASSIFICATION_CHECKS } from "./classification";
import { COST_CHECKS } from "./cost";
import { POLICY_CHECKS } from "./policy";
import { STORY_CHECK } from "../stories/check";
import { DRIFT_CHECK } from "../drift/check";
import type { CheckDefinition } from "./types";

// Every check the analyst runs on its own, in the order a scan runs them.

/** The documentation page that lists every check, its thresholds and assumptions. */
export const CHECKS_DOCS_URL = "https://docs.shield360.ai/latest/shield360/ai-analyst-checks";

// Each check's data has its own shape.
export type AnyCheck = CheckDefinition<any>;

export const ALL_CHECKS: AnyCheck[] = [...AUDITOR_CHECKS, ...COST_CHECKS, STORY_CHECK, DRIFT_CHECK, ...POLICY_CHECKS, ...CLASSIFICATION_CHECKS];

export const checksOf = (kinds: CheckKind[]) => ALL_CHECKS.filter((c) => kinds.includes(c.kind));

export const checkById = (id: string) => ALL_CHECKS.find((c) => c.id === id);

/** Where the story pass and behaviour drift are documented. */
export const STORIES_DOCS_URL = "https://docs.shield360.ai/latest/shield360/ai-analyst-stories";
const OWN_PAGE: Record<string, string> = { story_pass: `${STORIES_DOCS_URL}#stories`, behaviour_drift: `${STORIES_DOCS_URL}#behaviour-drift` };

/** The check's own section of the documentation. */
export const docsFor = (id: string) => OWN_PAGE[id] ?? `${CHECKS_DOCS_URL}#${id.replace(/_/g, "-")}`;

/** A check's title and what to do about what it finds, for a reader. */
export function describeCheck(id: string): { title: string; remediation: string } {
	const text = getMessage().ANALYST_CHECKS[id as keyof ReturnType<typeof getMessage>["ANALYST_CHECKS"]];
	return text ?? { title: id, remediation: "" };
}
