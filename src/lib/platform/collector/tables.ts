// ClickHouse tables that hold endpoint-collector data.
//
// The collector (cli/internal/collector) sends OTLP log records; materialized
// views on otel_logs copy each event type into its table. Event names and
// attribute keys are a contract with cli/internal/collector/emit.go.

export const COLLECTOR_SERVICE_NAME = "shield360-collector";

export const COLLECTOR_EVENTS = {
	usage: "shield360.collector.usage",
	outputSession: "shield360.collector.output_session",
	appActivity: "shield360.collector.app_activity",
	siteActivity: "shield360.collector.site_activity",
	appSpan: "shield360.collector.app_span",
	machineState: "shield360.collector.machine_state",
	browsingVisit: "shield360.collector.browsing_visit",
	networkObservation: "shield360.collector.network_observation",
	heartbeat: "shield360.collector.heartbeat",
	guardDecision: "shield360.guard.decision",
	// SHIELD: an SDK's periodic guard heartbeat: which guards are on, in which mode. No content.
	guardHeartbeat: "shield360.guard.heartbeat",
	// SHIELD: prompt injection found in what an agent was about to read or send.
	injectionDetection: "shield360.injection.detection",
	// SHIELD: a sequence policy held for something an agent did.
	sequenceViolation: "shield360.sequence.violation",
	// SHIELD: interaction records — every prompt a person submitted to an AI
	// site, whatever the guard decided (the browser extension).
	aiInteraction: "shield360.ai.interaction",
	// SHIELD: AI software installed or configured on a machine: apps, local
	// model runtimes, editor AI extensions and MCP servers (cli/internal/collector/aisoftware).
	aiSoftware: "shield360.collector.ai_software",
	// SHIELD: on-device AI — a running application with AI inference loaded
	// (cli/internal/collector/airuntime).
	aiRuntime: "shield360.collector.ai_runtime",
	// SHIELD: runtime protection (RASP) — an attack an SDK's RASP saw at a
	// sink, and the packages an app runs (sdk/rasp/README.md "Events").
	raspEvent: "shield360.rasp.event",
	raspComponent: "shield360.rasp.component",
	// SHIELD: passive IAST — a vulnerability an SDK's RASP saw in normal traffic (sdk/rasp/README.md "Passive IAST").
	raspVulnerability: "shield360.rasp.vulnerability",
	// SHIELD: virtual patching, OS layer — what a controller's runtime
	// containment saw or stopped in a host or workload (shield360-controller/internal/containment).
	containmentEvent: "shield360.containment.event",
	// SHIELD: AI app security — what an app's SDK checks found (sdk */ai-security).
	aiSecurity: "shield360.ai_security.event",
} as const;

export const COLLECTOR_TABLES = {
	usage: "shield360_collector_usage",
	outputSessions: "shield360_collector_output_sessions",
	appActivity: "shield360_collector_app_activity",
	siteActivity: "shield360_collector_site_activity",
	appSpans: "shield360_collector_app_spans",
	machineStates: "shield360_collector_machine_states",
	browsingVisits: "shield360_collector_browsing_visits",
	networkObservations: "shield360_collector_network_observations",
	heartbeats: "shield360_collector_heartbeats",
	guardEvents: "shield360_guard_events",
	// SHIELD: SDK guard heartbeats, apart from guard decisions so no decision count can include them.
	guardHeartbeats: "shield360_guard_heartbeats",
	injectionEvents: "shield360_injection_events",
	policyViolations: "shield360_policy_violations",
	aiInteractions: "shield360_ai_interactions",
	// SHIELD: AI software inventory.
	aiSoftware: "shield360_collector_ai_software",
	// SHIELD: on-device AI.
	aiRuntimes: "shield360_collector_ai_runtimes",
	// SHIELD: runtime protection (RASP).
	raspEvents: "shield360_rasp_events",
	raspComponents: "shield360_rasp_components",
	// SHIELD: passive IAST — vulnerability reports, keyed by fingerprint.
	raspVulnerabilities: "shield360_rasp_vulnerabilities",
	// SHIELD: runtime containment events, per host or workload.
	containmentEvents: "shield360_containment_events",
	// SHIELD: AI app security events, per app.
	aiSecurityEvents: "shield360_ai_security_events",
} as const;

/** Copies of records under legal hold. No expiry: kept until the hold is released. */
export const LEGAL_HOLD_RECORDS_TABLE = "shield360_legal_hold_records";
