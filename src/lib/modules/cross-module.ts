import type { ModuleId } from "@/lib/modules/catalog";

// SHIELD: product modules — every place a page reads another module's data,
// and what it shows when the organisation does not hold that module. The
// audit behind it (2026-10): each page's reachable components, every API path
// they call, and the module routes.ts gives it, compared with the page's own.
//
//   teaser    the panel is replaced by "Add <module> to see <what>"
//             (components/module-teaser.tsx); its request is never sent
//   omitted   the request is not sent and the page shows nothing in its
//             place: secondary detail where a teaser would be noise (a
//             second Finance teaser on the same page, a per-alert panel),
//             or an input that has a manual fallback
//
// __tests__/lib/modules/cross-module.test.ts holds every entry's file to
// guarding the request, and the API path to the module named here. Actions
// (a button that changes another module's data) are not panels: the server
// answers module_required and the upgrade prompt opens, as for any action.
// Rex (core) reading the model providers is not gated at all: routes.ts
// MODULE_EXEMPT_API_ROUTES treats that read as core.

export type CrossModuleFetch = {
	/** The component that makes the request, under src/. */
	file: string;
	/** The page or pages it appears on. */
	pages: string;
	api: string;
	module: ModuleId;
	show: "teaser" | "omitted";
	/** The MODULE_TEASER_WHAT key, for a teaser. */
	what?: string;
};

export const CROSS_MODULE_FETCHES: readonly CrossModuleFetch[] = Object.freeze([
	// Security person and computer pages (Visibility).
	{ file: "components/(playground)/collector/subject-details.tsx", pages: "/visibility/person, /visibility/computer", api: "/api/visibility/spend-report", module: "finance", show: "teaser", what: "spend" },
	{ file: "components/(playground)/collector/subject-details.tsx", pages: "/visibility/person", api: "/api/visibility/vendor-spend", module: "finance", show: "omitted" },
	// Finance pages.
	{ file: "components/(playground)/executive/executive-page.tsx", pages: "/executive", api: "/api/analyst/narrative", module: "security", show: "teaser", what: "briefing" },
	{ file: "components/(playground)/collector/drilldown-panel.tsx", pages: "/costs (and Visibility)", api: "/api/visibility/drilldown", module: "security", show: "teaser", what: "drilldown" },
	{ file: "components/(playground)/costs/sessions-behind.tsx", pages: "/costs", api: "/api/coding-agents/sessions", module: "developer", show: "teaser", what: "sessions" },
	// SHIELD: Command — the command view's security part.
	{ file: "components/(playground)/command/command-view-page.tsx", pages: "/command", api: "/api/command/security", module: "security", show: "teaser", what: "command_security" },
	// Platform pages.
	{ file: "components/(playground)/alerts/inbox.tsx", pages: "/alerts", api: "/api/analyst/investigations", module: "security", show: "omitted" },
	{ file: "components/(playground)/compliance/ai-inventory-asset.tsx", pages: "/compliance/ai-inventory/asset", api: "/api/governance/impact-assessments", module: "compliance", show: "teaser", what: "impact" },
	{ file: "app/(playground)/settings/collection/page.tsx", pages: "/settings/collection", api: "/api/governance/approved-models", module: "security", show: "teaser", what: "approved_models" },
	{ file: "components/(playground)/telemetry-source/data-sources-page.tsx", pages: "/connectors", api: "/api/scanners/runtime", module: "security", show: "teaser", what: "scanner" },
	// Observability pages.
	{ file: "app/(playground)/context/[id]/page.tsx", pages: "/context/[id]", api: "/api/rule-engine/rules", module: "security", show: "teaser", what: "rules" },
	{ file: "components/(playground)/context/linked-documents.tsx", pages: "/context/[id], /context/new", api: "/api/documents", module: "security", show: "teaser", what: "documents" },
	{ file: "app/(playground)/prompt-hub/[id]/page.tsx", pages: "/prompt-hub/[id]", api: "/api/rule-engine/rules", module: "security", show: "teaser", what: "rules" },
	{ file: "app/(playground)/prompt-hub/page.tsx", pages: "/prompt-hub", api: "/api/rule-engine/rules", module: "security", show: "omitted" },
	{ file: "app/(playground)/evaluations/types/[id]/page.tsx", pages: "/evaluations/types/[id]", api: "/api/rule-engine/rules", module: "security", show: "teaser", what: "rules" },
	{ file: "components/(playground)/evaluations/evaluation-types-section.tsx", pages: "/evaluations", api: "/api/rule-engine/rules", module: "security", show: "omitted" },
	{ file: "components/(playground)/evaluations/evaluation-analytics.tsx", pages: "/evaluations", api: "/api/rule-engine/rules", module: "security", show: "omitted" },
	{ file: "components/(playground)/observability/trace-detail-page.tsx", pages: "/telemetry/traces/[id]", api: "/api/visibility/options", module: "security", show: "omitted" },
	{ file: "components/(playground)/observability/trace-detail-page.tsx", pages: "/telemetry/traces/[id]", api: "/api/scanners/findings", module: "security", show: "teaser", what: "scanner" },
	// Security pages.
	{ file: "app/(playground)/agents/[agentKey]/page.tsx", pages: "/agents/[agentKey]", api: "/api/telemetry/request", module: "observability", show: "teaser", what: "telemetry" },
	{ file: "app/(playground)/agents/[agentKey]/page.tsx", pages: "/agents/[agentKey] (coding agents)", api: "/api/coding-agents/sessions", module: "developer", show: "teaser", what: "coding_agent" },
	// SHIELD: the app hub — the app's costs and detections on its own page.
	{ file: "app/(playground)/agents/[agentKey]/page.tsx", pages: "/agents/[agentKey] costs tab", api: "/api/costs/applications", module: "finance", show: "teaser", what: "app_costs" },
	{ file: "app/(playground)/agents/[agentKey]/page.tsx", pages: "/agents/[agentKey] detections tab", api: "/api/compliance/violations", module: "security", show: "teaser", what: "app_detections" },
	// The traffic map stays Security's; the span behind a row is Observability's telemetry.
	{ file: "components/(playground)/traffic/span-rows.tsx", pages: "/traffic, /agents/[agentKey] traffic tab", api: "/api/telemetry/request/span", module: "observability", show: "teaser", what: "span" },
	{ file: "app/(playground)/rule-engine/[id]/page.tsx", pages: "/rule-engine/[id]", api: "/api/context", module: "observability", show: "teaser", what: "entities" },
	{ file: "components/(playground)/agent-access/agents-panel.tsx", pages: "/agent-access", api: "/api/context", module: "observability", show: "omitted" },
	// SHIELD: logs — Security reads logs at /security/logs; the app picker reads Observability's service list.
	{ file: "components/(playground)/observability/signal-page.tsx", pages: "/security/logs, /security/traces", api: "/api/telemetry/services", module: "observability", show: "omitted" },
	// Compliance pages.
	{ file: "components/(playground)/compliance/legal-holds.tsx", pages: "/compliance/legal-holds", api: "/api/visibility/roster", module: "security", show: "omitted" },
]);
