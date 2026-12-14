import { redirect } from "next/navigation";
import { legacyRulesPageRedirect } from "@/lib/security/rules/legacy-pages";

// SHIELD: one rules engine — RASP → Rules & setup is the RASP section of
// Security → Rules → Protection settings now (setup steps, per-app modes and
// checks, rule drafts). ?app=, ?ruleRoute=, ?ruleAttack= and ?ruleAction= are
// kept; ?draftExpr= opens the draft rule on the Rules tab.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	redirect(legacyRulesPageRedirect("rasp", await props.searchParams));
}
