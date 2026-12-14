// SHIELD: control status by framework — which evidence checks back the
// controls of the packs that predate them (OWASP ASI). Kept here rather than
// in the inherited pack files; a pack written since (ISO/IEC 42001, the full
// NIST AI RMF Core, and the EU AI Act's operator Articles) declares
// `evidence_checks` on each control.
//
// SHIELD: agent tests red teaming backs only the controls every red-team pass
// exercises, whatever suites a target runs: Art. 15 (robustness and
// cybersecurity against attempts to alter the system's use or behaviour) and
// ASI01 (goal hijack: every strategy is an attempt to make the agent follow an
// attacker's instruction); in the NIST AI RMF pack, which declares its own,
// MEASURE-2.7 (security and resilience), MEASURE-2.1 (test sets and tools are
// documented) and GOVERN-4.3 (testing is enabled). Controls that only some
// suites touch (privacy, tool misuse, secrets) are left to the checks that
// observe them directly.
//
// SHIELD: data lineage backs EU AI Act Art. 10 (data governance: where data
// comes from and how it is handled); in the NIST AI RMF pack, which declares
// its own, MEASURE-2.10 (privacy risk is examined: which sensitive data
// reaches which models and tools, and what the controls did).
//
// Every control also keeps its per-trace finding categories, which are rolled
// up over the period as one more check (checks.ts, findingsCheck).

import type { EvidenceCheckId } from "./types";

export const CONTROL_EVIDENCE: Record<string, Record<string, EvidenceCheckId[]>> = {
	"owasp-asi": {
		ASI01: ["injection.detection", "injection.detections", "agent_tests.red_teamed"],
		ASI02: ["oversight.sequence_policies"],
		ASI03: ["third_party.key_hygiene", "oversight.coding_agents", "provenance.recorded", "agents.authorized", "agents.owned"],
		ASI04: ["third_party.vendors", "models.approved_list", "models.unapproved_use"],
		ASI05: ["data_protection.enabled", "data_protection.violations", "oversight.coding_agents"],
		ASI06: ["injection.detection"],
		ASI07: ["oversight.sequence_policies"],
		ASI08: ["alerting.configured", "oversight.sequence_policies"],
		ASI09: ["oversight.coding_agents", "evaluations.running"],
		ASI10: ["inventory.registered", "inventory.ownership", "oversight.sequence_policies", "agents.owned"],
	},
};
