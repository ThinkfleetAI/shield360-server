import getMessage from "@/constants/messages";

// The kinds of alert Shield360 raises.
//
// A kind names what happened ("spend.threshold", "prompt_injection.detected").
// Rules raise the metric kinds on a schedule; features raise the event kinds
// as things happen, through emitAlertEvent (lib/alerts/emit.ts). A feature may
// emit a kind that is not listed here — the alert is still recorded and routed
// — but a listed kind gets a description in the UI, a default severity, and
// its own dedupe window.

export const ALERT_SEVERITIES = ["info", "warning", "critical"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export const isAlertSeverity = (value: unknown): value is AlertSeverity =>
	typeof value === "string" && (ALERT_SEVERITIES as readonly string[]).includes(value);

const RANK: Record<AlertSeverity, number> = { info: 0, warning: 1, critical: 2 };

/** Whether `severity` is at least `floor`: critical ≥ warning ≥ info. */
export const severityAtLeast = (severity: AlertSeverity, floor: AlertSeverity) => RANK[severity] >= RANK[floor];

export type AlertKindSource = "rule" | "event";

export type AlertKind = {
	kind: string;
	/** Raised by a scheduled rule, or emitted by a feature as it happens. */
	source: AlertKindSource;
	defaultSeverity: AlertSeverity;
	description: string;
	/** Repeats of an open alert within this many minutes are counted on it, not raised again. */
	dedupeWindowMinutes: number;
};

/** A kind is lower-case words separated by dots, dashes or underscores. */
export const KIND_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

export const isValidKind = (value: unknown): value is string => typeof value === "string" && KIND_PATTERN.test(value);

export const DEFAULT_DEDUPE_WINDOW_MINUTES = 60;

export function alertKinds(): AlertKind[] {
	const m = getMessage();
	return [
		// Raised by rules (lib/alerts/rules/types.ts).
		{ kind: "spend.threshold", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_SPEND_THRESHOLD, dedupeWindowMinutes: 60 },
		{ kind: "spend.spike", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_SPEND_SPIKE, dedupeWindowMinutes: 60 },
		{ kind: "guard.blocked", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_GUARD_BLOCKED, dedupeWindowMinutes: 60 },
		{ kind: "collector.silent", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_COLLECTOR_SILENT, dedupeWindowMinutes: 60 },
		{ kind: "inventory.first_seen", source: "rule", defaultSeverity: "info", description: m.ALERT_KIND_FIRST_SEEN, dedupeWindowMinutes: 24 * 60 },
		{ kind: "auth.failed_sign_ins", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_FAILED_SIGN_INS, dedupeWindowMinutes: 60 },
		{ kind: "gateway.denied", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_GATEWAY_DENIED, dedupeWindowMinutes: 60 },
		{ kind: "evaluation.failures", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_EVALUATION_FAILURES, dedupeWindowMinutes: 60 },
		// SHIELD: span rules. A rule's own repeat interval replaces this window (lib/alerts/span-rules/record.ts).
		{ kind: "span.match", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_SPAN_MATCH, dedupeWindowMinutes: 60 },
		{ kind: "span.health", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_SPAN_HEALTH, dedupeWindowMinutes: 60 },
		// SHIELD: release tracking — once per application, release and metric.
		{ kind: "release.regression", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_RELEASE_REGRESSION, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: forecast rules.
		{ kind: "forecast.breach", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_FORECAST_BREACH, dedupeWindowMinutes: 60 },
		// SHIELD: application logs — windowed log rules.
		{ kind: "log.health", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_LOG_HEALTH, dedupeWindowMinutes: 60 },
		// SHIELD: cost per end customer.
		{ kind: "spend.customer_margin", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_CUSTOMER_MARGIN, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: infrastructure — server, container or process metric thresholds.
		{ kind: "infra.metric", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_INFRA_METRIC, dedupeWindowMinutes: 60 },
		// SHIELD: anomaly rules and composite triggers.
		{ kind: "behavior.anomaly", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_BEHAVIOR_ANOMALY, dedupeWindowMinutes: 60 },
		{ kind: "rule.composite", source: "rule", defaultSeverity: "critical", description: m.ALERT_KIND_RULE_COMPOSITE, dedupeWindowMinutes: 60 },
		// SHIELD: log-based metrics.
		{ kind: "log.metric", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_LOG_METRIC, dedupeWindowMinutes: 60 },
		// SHIELD: SLO burn-rate rules.
		{ kind: "slo.burn_rate", source: "rule", defaultSeverity: "critical", description: m.ALERT_KIND_SLO_BURN_RATE, dedupeWindowMinutes: 60 },
		// SHIELD: query-threshold rules (migrated Datadog monitors among them).
		{ kind: "query.threshold", source: "rule", defaultSeverity: "warning", description: m.ALERT_KIND_QUERY_THRESHOLD, dedupeWindowMinutes: 60 },

		// Emitted by features as things happen.
		// SHIELD: response rules — one per fired rule and target (the rule's cooldown bounds repeats).
		// SHIELD: ingest caps — 80% and 100% of an environment's daily cap (lib/ingest-controls).
		// SHIELD: identity-aware access — once a day per Edge instance and route set.
		{ kind: "edge.sign_in_not_enforced", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_EDGE_SIGN_IN_GAP, dedupeWindowMinutes: 24 * 60 },
		{ kind: "ingest.cap_warning", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_INGEST_CAP_WARNING, dedupeWindowMinutes: 24 * 60 },
		{ kind: "ingest.cap_reached", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_INGEST_CAP_REACHED, dedupeWindowMinutes: 24 * 60 },
		{ kind: "response_rule.fired", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_RESPONSE_RULE_FIRED, dedupeWindowMinutes: 60 },
		{ kind: "budget.threshold", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_BUDGET_THRESHOLD, dedupeWindowMinutes: 24 * 60 },
		{ kind: "budget.exceeded", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_BUDGET_EXCEEDED, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: budget enforcement — someone asked to lift a budget's warn, throttle or block.
		{ kind: "budget.override_requested", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_BUDGET_OVERRIDE_REQUESTED, dedupeWindowMinutes: 60 },
		// SHIELD: vendor spend limits — one alert per sync that found changes; one per threshold per limit per period.
		{ kind: "vendor_limit.changed", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_VENDOR_LIMIT_CHANGED, dedupeWindowMinutes: 60 },
		{ kind: "vendor_limit.threshold", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_VENDOR_LIMIT_THRESHOLD, dedupeWindowMinutes: 24 * 60 },
		{ kind: "vendor_limit.reached", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_VENDOR_LIMIT_REACHED, dedupeWindowMinutes: 24 * 60 },
		{ kind: "badge.revoked", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_BADGE_REVOKED, dedupeWindowMinutes: 24 * 60 },
		{ kind: "inventory.new_asset", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_INVENTORY_NEW_ASSET, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: inventory decisions. One alert per lapse, and at most one a day per rejected asset in use.
		{ kind: "inventory.decision_expired", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_INVENTORY_DECISION_EXPIRED, dedupeWindowMinutes: 24 * 60 },
		{ kind: "inventory.rejected_in_use", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_INVENTORY_REJECTED_IN_USE, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: AI account identity — once per person, machine, tool and account.
		{ kind: "ai_accounts.personal_in_use", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AI_ACCOUNTS_PERSONAL, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: feature flags — a schedule or an automation changed a flag, or could not.
		{ kind: "feature_flag.changed_automatically", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_FLAG_CHANGED_AUTOMATICALLY, dedupeWindowMinutes: 24 * 60 },
		{ kind: "feature_flag.automatic_change_held", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_FLAG_AUTOMATIC_HELD, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: Claude plan limits and extra usage — once per transition (lib/platform/ai-plan/alerts.ts).
		{ kind: "ai_plan.limit_reached", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_AI_PLAN_LIMIT, dedupeWindowMinutes: 24 * 60 },
		{ kind: "ai_plan.extra_usage_started", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AI_PLAN_EXTRA_STARTED, dedupeWindowMinutes: 7 * 24 * 60 },
		{ kind: "ai_plan.reader_unrecognised", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AI_PLAN_UNRECOGNISED, dedupeWindowMinutes: 24 * 60 },
		{ kind: "ai_plan.extra_usage_cap_reached", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AI_PLAN_EXTRA_CAP, dedupeWindowMinutes: 7 * 24 * 60 },
		// SHIELD: inventory lifecycle — an asset's material attributes moved from the accepted baseline (once per new fingerprint), or it went unseen past the grace period on healthy sources (once per disappearance).
		{ kind: "inventory.changed", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_INVENTORY_CHANGED, dedupeWindowMinutes: 24 * 60 },
		{ kind: "inventory.vanished", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_INVENTORY_VANISHED, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: the AI risk register. An asset's score rose to the threshold (once per crossing), or an accepted risk's acceptance ran out.
		{ kind: "risk.threshold", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_RISK_THRESHOLD, dedupeWindowMinutes: 24 * 60 },
		{ kind: "risk.acceptance_expired", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_RISK_ACCEPTANCE_EXPIRED, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: security cases — assigned, escalated, and past their SLA due date (once per due date).
		{ kind: "case.assigned", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_CASE_ASSIGNED, dedupeWindowMinutes: 60 },
		{ kind: "case.escalated", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_CASE_ESCALATED, dedupeWindowMinutes: 60 },
		{ kind: "case.sla_breached", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_CASE_SLA_BREACHED, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: findings — a finding's corrective action passed its due date. Once per due date.
		{ kind: "finding.overdue", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_FINDING_OVERDUE, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: AI intake — a request waits for review, was decided, or its approval lapses soon (once per expiry).
		{ kind: "intake.submitted", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_INTAKE_SUBMITTED, dedupeWindowMinutes: 60 },
		{ kind: "intake.decided", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_INTAKE_DECIDED, dedupeWindowMinutes: 24 * 60 },
		{ kind: "intake.expiring", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_INTAKE_EXPIRING, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: EU AI Act Art. 5 — a request is held until its requester answers the screening (at most once a day per request).
		{ kind: "intake.screening_needed", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_INTAKE_SCREENING_NEEDED, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: internal audits and management reviews — a planned audit or the next management review is overdue. Once per date.
		{ kind: "internal_audit.overdue", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_INTERNAL_AUDIT_OVERDUE, dedupeWindowMinutes: 24 * 60 },
		{ kind: "management_review.overdue", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_MANAGEMENT_REVIEW_OVERDUE, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: AI system impact assessments — an approved assessment passed its next review date. Once per review date.
		{ kind: "impact_assessment.overdue", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_IMPACT_ASSESSMENT_OVERDUE, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: NAIC AIS Program — an adopted program document passed its next review day. Once per day due.
		{ kind: "ais_program.review_overdue", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AIS_PROGRAM_REVIEW_OVERDUE, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: third-party vendor oversight — a vendor's review is overdue (once per review date), or its due diligence lapses within 30 days (once per lapse date).
		{ kind: "vendor.review_overdue", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_VENDOR_REVIEW_OVERDUE, dedupeWindowMinutes: 24 * 60 },
		{ kind: "vendor.evidence_expiring", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_VENDOR_EVIDENCE_EXPIRING, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: EU AI Act Art. 73 — a serious incident was recorded (with its reporting deadline), or is open past it (once per deadline).
		{ kind: "ai_incident.recorded", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AI_INCIDENT_RECORDED, dedupeWindowMinutes: 24 * 60 },
		{ kind: "ai_incident.overdue", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_AI_INCIDENT_OVERDUE, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: agent authorization — an elevation waits for approval, a kill switch was pulled, or an access review is overdue (once per due date).
		{ kind: "agent_authorization.elevation_requested", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_AGENT_AUTHZ_ELEVATION, dedupeWindowMinutes: 60 },
		{ kind: "agent_authorization.kill_switch", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_AGENT_AUTHZ_KILL, dedupeWindowMinutes: 60 },
		{ kind: "agent_authorization.review_overdue", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AGENT_AUTHZ_REVIEW, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: agent identity coverage — an agent's owner is no longer an active member. Once per owner.
		{ kind: "agent_authorization.owner_orphaned", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AGENT_AUTHZ_ORPHANED, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: verified MCP — a pinned service's tools changed; the change waits for approval.
		{ kind: "mcp_server.changed", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_MCP_SERVER_CHANGED, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: agent Blueprints — an agent used, tried or holds something outside its approved design, or spent over it.
		{ kind: "agent_blueprint.drift", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AGENT_BLUEPRINT_DRIFT, dedupeWindowMinutes: 24 * 60 },
		{ kind: "prompt_injection.detected", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_PROMPT_INJECTION, dedupeWindowMinutes: 15 },
		// SHIELD: the AI proxy warned or blocked a model outside the approved list.
		{ kind: "models.unapproved_use", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_UNAPPROVED_MODEL, dedupeWindowMinutes: 60 },
		{ kind: "guard.sensitive_data", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_GUARD_SENSITIVE_DATA, dedupeWindowMinutes: 15 },
		// SHIELD: runtime protection — an app's RASP saw an exploit attempt at a sink. One per app, attack, rule and decision per window; monitored ones are critical.
		{ kind: "rasp.attack", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_RASP_ATTACK, dedupeWindowMinutes: 15 },
		// SHIELD: virtual patching — a protection promoted to block stepped back to monitor on a false-positive signal (patch-feed/promote-run.ts).
		{ kind: "virtual_patch.demoted", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_VIRTUAL_PATCH_DEMOTED, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: virtual patching — a verification run sent a protection's own exploit sample and the patch did not record it (red-team/cve/store.ts).
		{ kind: "virtual_patch.verification_failed", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_VIRTUAL_PATCH_VERIFY_FAILED, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: code security — a scan found critical or high findings new to the environment; one per target and scan (lib/security/code/alerts.ts).
		{ kind: "code_security.finding", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_CODE_SECURITY_FINDING, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: AI app security — what an app's SDK checks found, one alert per app, check and kind per window.
		{ kind: "ai_security.indirect_injection", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AI_SECURITY_INJECTION, dedupeWindowMinutes: 15 },
		{ kind: "ai_security.jailbreak", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AI_SECURITY_JAILBREAK, dedupeWindowMinutes: 15 },
		{ kind: "ai_security.output", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AI_SECURITY_OUTPUT, dedupeWindowMinutes: 15 },
		{ kind: "ai_security.tool_denied", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_AI_SECURITY_TOOL_DENIED, dedupeWindowMinutes: 60 },
		{ kind: "ai_security.rate_limited", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AI_SECURITY_RATE_LIMITED, dedupeWindowMinutes: 60 },
		{ kind: "ai_security.mcp_tool", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AI_SECURITY_MCP, dedupeWindowMinutes: 60 },
		{ kind: "ai_security.rag", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AI_SECURITY_RAG, dedupeWindowMinutes: 15 },
		{ kind: "ai_security.config", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_AI_SECURITY_CONFIG, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: email safety — a suspicious or malicious email, one alert per campaign and severity (lib/security/email-safety/raise.ts).
		{ kind: "email_safety.threat", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_EMAIL_THREAT, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: NVIDIA OpenShell — a sandbox's policy refused access (one per sandbox, destination and rule), or a sandbox replaced its policy.
		{ kind: "openshell.denied", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_OPENSHELL_DENIED, dedupeWindowMinutes: 60 },
		{ kind: "openshell.policy_changed", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_OPENSHELL_POLICY_CHANGED, dedupeWindowMinutes: 60 },
		{ kind: "collector.tamper", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_COLLECTOR_TAMPER, dedupeWindowMinutes: 60 },
		// SHIELD: enforcement coverage — a collector, browser extension or AI proxy stopped calling in. Once per silence per device.
		{ kind: "enforcement.point_silent", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_ENFORCEMENT_POINT_SILENT, dedupeWindowMinutes: 24 * 60 },
		// One alert per run: the dedupe key is the suite and the run, so the window only absorbs retries.
		{ kind: "agent_tests.regression", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_AGENT_TESTS_REGRESSION, dedupeWindowMinutes: 24 * 60 },
		{ kind: "agent_tests.failed", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_AGENT_TESTS_FAILED, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: a sequence policy held; the severity is the policy's own.
		{ kind: "policy.violation", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_POLICY_VIOLATION, dedupeWindowMinutes: 60 },
		// SHIELD: collector protection — an agent read or sent a decoy credential. Once per device and session or subject an hour.
		{ kind: "canary.triggered", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_CANARY_TRIGGERED, dedupeWindowMinutes: 60 },
		// SHIELD: collector protection — a collector rule blocked, or an alert rule matched. Once per rule and session an hour.
		{ kind: "collector.rule", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_COLLECTOR_RULE, dedupeWindowMinutes: 60 },
		// SHIELD: a detection rule matched; the severity is the rule's own. One alert per rule, group and window.
		{ kind: "detection.match", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_DETECTION_MATCH, dedupeWindowMinutes: 60 },
		// SHIELD: agent containment — a containing rule matched too many agents and contained none. Once per rule and window.
		// SHIELD: behavior engine — an app's signal is unusual or about to cross a line. The cooldown is the organisation's own.
		{ kind: "behavior.finding", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_BEHAVIOR_FINDING, dedupeWindowMinutes: 60 },
		{ kind: "detection.containment_held", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_DETECTION_CONTAINMENT_HELD, dedupeWindowMinutes: 60 },
		// SHIELD: the AI analyst's weekly briefing is ready: a link only. One a week per environment.
		{ kind: "analyst.weekly_briefing", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_ANALYST_WEEKLY_BRIEFING, dedupeWindowMinutes: 7 * 24 * 60 },
		// SHIELD: usage metering — monitored people or production apps reached 90% or 100% of the licence or plan. Once per threshold per month.
		{ kind: "usage.threshold", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_USAGE_THRESHOLD, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: app limits (SaaS) — a production app's AI telemetry refused over the plan's count. Once per app per month (app_refusals.alerted_at).
		{ kind: "usage.app_refused", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_USAGE_APP_REFUSED, dedupeWindowMinutes: 31 * 24 * 60 },
		// SHIELD: managed services — the monitoring provider reported a finding. One alert per finding.
		{ kind: "managed.finding", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_MANAGED_FINDING, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: managed tiers — the provider asks for an action, or ran a pre-approved playbook. One alert per action and state.
		{ kind: "managed.action", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_MANAGED_ACTION, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: CVE impact reports — a known CVE affects what an environment runs. Once per impact, plus once for its escalation.
		{ kind: "known_cve.impact", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_KNOWN_CVE_IMPACT, dedupeWindowMinutes: 7 * 24 * 60 },
		// SHIELD: hosted fair use — once a month each, per organisation (fair-use.ts, fair-use-meter.ts).
		{ kind: "fair_use.platform_ai_threshold", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_FAIR_USE_AI_THRESHOLD, dedupeWindowMinutes: 31 * 24 * 60 },
		{ kind: "fair_use.platform_ai_reached", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_FAIR_USE_AI_REACHED, dedupeWindowMinutes: 31 * 24 * 60 },
		{ kind: "fair_use.telemetry_threshold", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_FAIR_USE_TELEMETRY_THRESHOLD, dedupeWindowMinutes: 31 * 24 * 60 },
		{ kind: "fair_use.telemetry_reached", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_FAIR_USE_TELEMETRY_REACHED, dedupeWindowMinutes: 31 * 24 * 60 },
		{ kind: "fair_use.telemetry_ceiling", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_FAIR_USE_TELEMETRY_CEILING, dedupeWindowMinutes: 31 * 24 * 60 },
		// SHIELD: free app protection — the free tool's stored WAF and RASP events reached the month's cap. Once a month (hosted_usage.protection_capped_at).
		{ kind: "fair_use.protection_events_capped", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_FAIR_USE_PROTECTION_EVENTS_CAPPED, dedupeWindowMinutes: 31 * 24 * 60 },
		// SHIELD: error tracking — an error never seen before, or a resolved one seen again.
		{ kind: "issue.new", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_ISSUE_NEW, dedupeWindowMinutes: 24 * 60 },
		{ kind: "issue.regression", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_ISSUE_REGRESSION, dedupeWindowMinutes: 60 },
		// SHIELD: uptime monitoring — a monitor failed its checks (open until it recovers), or its certificate expires soon (once a day per expiry).
		{ kind: "uptime.down", source: "event", defaultSeverity: "critical", description: m.ALERT_KIND_UPTIME_DOWN, dedupeWindowMinutes: 24 * 60 },
		{ kind: "uptime.tls_expiring", source: "event", defaultSeverity: "warning", description: m.ALERT_KIND_UPTIME_TLS, dedupeWindowMinutes: 24 * 60 },
		// SHIELD: sensitive-value reveal.
		{ kind: "sensitive_value.revealed", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_SENSITIVE_REVEALED, dedupeWindowMinutes: 60 },
		{ kind: "custom", source: "event", defaultSeverity: "info", description: m.ALERT_KIND_CUSTOM, dedupeWindowMinutes: DEFAULT_DEDUPE_WINDOW_MINUTES },
	];
}

export function alertKind(kind: string): AlertKind | undefined {
	return alertKinds().find((k) => k.kind === kind);
}

export function dedupeWindowMinutesOf(kind: string): number {
	return alertKind(kind)?.dedupeWindowMinutes ?? DEFAULT_DEDUPE_WINDOW_MINUTES;
}
