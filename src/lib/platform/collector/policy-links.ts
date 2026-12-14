// SHIELD: central policy — where each part of the enforcement policy is
// edited (Compliance -> Policies), for links from Settings, the extension and
// proxy panels, and the home checklist. The page is one scrolling page with a
// section per part; Violations is its own page. Old ?tab= links still work:
// the page redirects them.

export const POLICIES_PATH = "/compliance/policies";
// SHIELD: security consolidation — Violations is the violations source's own view of the one Detections list; the old address redirects.
export const VIOLATIONS_PATH = "/detections/violations";

/** The values the page's old tabs used in ?tab=. */
export const POLICY_TABS = {
	violations: "violations",
	sensitiveData: "sensitive-data",
	aiTools: "ai-tools",
	codingAgents: "coding-agents",
	sequence: "policies",
} as const;
export type PolicyTab = (typeof POLICY_TABS)[keyof typeof POLICY_TABS];

const SECTION_OF_TAB: Record<PolicyTab, string> = {
	violations: "",
	"sensitive-data": "sensitive-data",
	"ai-tools": "ai-tools",
	"coding-agents": "coding-agents",
	policies: "sequence-policies",
};

/** A link to one part of the policy: its section on the page, or the Violations page. */
export const policyTabLink = (tab: PolicyTab) => (tab === POLICY_TABS.violations ? VIOLATIONS_PATH : `${POLICIES_PATH}#${SECTION_OF_TAB[tab]}`);

export const POLICY_LINKS = {
	sensitiveData: policyTabLink(POLICY_TABS.sensitiveData),
	aiTools: policyTabLink(POLICY_TABS.aiTools),
	codingAgents: policyTabLink(POLICY_TABS.codingAgents),
	/** The fail-closed toggle sits with the sensitive-data settings. */
	failClosed: policyTabLink(POLICY_TABS.sensitiveData),
	violations: VIOLATIONS_PATH,
} as const;

// SHIELD: security consolidation — old Policies URLs are redirected on the server now (lib/security/rules/legacy-pages.ts foldedRulesRedirect).
