import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runControlSnapshots } from "@/lib/platform/governance/controls/history";
// SHIELD: findings — the daily overdue alert runs after the snapshot.
import { runFindingOverdueAlerts } from "@/lib/platform/governance/findings/overdue";
// SHIELD: internal audits and management reviews — the overdue reminders run after the findings.
import { runManagementSystemReminders } from "@/lib/platform/governance/management-system/reminders";
// SHIELD: AI intake — approvals that lapse soon raise intake.expiring, once per expiry.
import { runIntakeExpiringAlerts } from "@/lib/platform/governance/intake/alerts";
// SHIELD: AI system impact assessments — the overdue reassessment alert runs last.
import { runImpactAssessmentOverdueAlerts } from "@/lib/platform/governance/impact/overdue";
// SHIELD: NAIC AIS Program — adopted program documents past their next review day.
import { runAisProgramReminders } from "@/lib/platform/governance/ais-program/reminders";
// SHIELD: agent authorization — overdue access reviews and the decision log's retention.
import { runAgentReviewOverdueAlerts } from "@/lib/platform/agent-authorization/alerts";
// SHIELD: verified MCP — pinned services are read again, so an upstream change is caught.
import { refreshCatalog } from "@/lib/platform/agent-gateway/resources";
import { recheckPinned } from "@/lib/platform/agent-gateway/verified";
// SHIELD: agent Blueprints — permissions wider than the approved design, and spend over it.
import { runBlueprintDriftAlerts } from "@/lib/platform/agent-blueprints/alerts";
import { pruneDecisions } from "@/lib/platform/agent-authorization/log";
// SHIELD: inbound agents — the inbound decision log ages out with the decision log.
import { pruneInboundDecisions } from "@/lib/platform/inbound-agents/log";
// SHIELD: Shield360 Bot Check — checks age out.
import { pruneBotCheckEvents } from "@/lib/platform/bot-check/store";
// SHIELD: agent passports — records of passports that have expired age out.
import { pruneIssuedPassports } from "@/lib/platform/agent-authorization/passports/verify";
// SHIELD: agent identity coverage — agents whose owner left the organisation.
import { runAgentOrphanedOwnerAlerts } from "@/lib/platform/agent-authorization/ownership";
// SHIELD: EU AI Act Art. 73 — serious incidents open past their reporting deadline.
import { runIncidentOverdueAlerts } from "@/lib/platform/governance/eu-ai-act/alerts";
// SHIELD: third-party vendor oversight — overdue vendor reviews and lapsing due diligence.
import { runVendorReminders } from "@/lib/platform/governance/vendors/reminders";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/governance/controls/history/cron — the daily control
// status snapshot. Cron-only. Records every environment's controls for the
// UTC day that just ended and deletes snapshots past the retention. Safe to
// run twice: a day run again replaces that day's rows. Then raises
// `finding.overdue` for findings whose due day has ended with the action not
// done, once per due date, and the internal audit and management review
// reminders: a planned audit past its date, a review past its interval, and
// `intake.expiring` for AI approvals that lapse soon, and
// `impact_assessment.overdue` for approved impact assessments past their next
// review date, once per date. The request body is not read.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const { day, environments, written, failed, controls, pruned } = await runControlSnapshots();
	let findings: { overdue: number; alerts: number; failed: number } | { error: true } = { error: true };
	try {
		findings = await runFindingOverdueAlerts();
	} catch (err) {
		consoleLog(`Finding overdue alerts failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	let reviews: Awaited<ReturnType<typeof runManagementSystemReminders>> | { error: true } = { error: true };
	try {
		reviews = await runManagementSystemReminders();
	} catch (err) {
		consoleLog(`Internal audit and management review reminders failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	let intake: Awaited<ReturnType<typeof runIntakeExpiringAlerts>> | { error: true } = { error: true };
	try {
		intake = await runIntakeExpiringAlerts();
	} catch (err) {
		consoleLog(`AI intake expiring alerts failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	let impactAssessments: Awaited<ReturnType<typeof runImpactAssessmentOverdueAlerts>> | { error: true } = { error: true };
	try {
		impactAssessments = await runImpactAssessmentOverdueAlerts();
	} catch (err) {
		consoleLog(`Impact assessment overdue alerts failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	// SHIELD: agent authorization — overdue access reviews raise an alert once per due date; old decisions age out.
	let agentReviews: Awaited<ReturnType<typeof runAgentReviewOverdueAlerts>> | { error: true } = { error: true };
	let agentDecisionsPruned: number | null = null;
	try {
		agentReviews = await runAgentReviewOverdueAlerts();
		agentDecisionsPruned = await pruneDecisions();
	} catch (err) {
		consoleLog(`Agent authorization daily job failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	// SHIELD: verified MCP — read pinned services' tools again; a change waits as pending with an alert.
	let mcpPinned: Awaited<ReturnType<typeof recheckPinned>> | { error: true } = { error: true };
	try {
		mcpPinned = await recheckPinned((tenantId, id) => refreshCatalog(tenantId, id));
	} catch (err) {
		consoleLog(`Pinned MCP recheck failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	// SHIELD: agent Blueprints — drift in permissions and spend, raised once per change.
	let blueprintDrift: Awaited<ReturnType<typeof runBlueprintDriftAlerts>> | { error: true } = { error: true };
	try {
		blueprintDrift = await runBlueprintDriftAlerts();
	} catch (err) {
		consoleLog(`Blueprint drift job failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	// SHIELD: inbound agents — inbound decisions past the retention age out.
	let inboundDecisionsPruned: number | null = null;
	try {
		inboundDecisionsPruned = await pruneInboundDecisions();
	} catch (err) {
		consoleLog(`Inbound decision log retention failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	let botCheckEventsPruned: number | null = null;
	try {
		botCheckEventsPruned = await pruneBotCheckEvents();
	} catch (err) {
		consoleLog(`Bot check events could not be pruned: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	let agentPassportsPruned: number | null = null;
	try {
		agentPassportsPruned = await pruneIssuedPassports();
	} catch (err) {
		consoleLog(`Agent passport records could not be pruned: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	// SHIELD: agent identity coverage — once per owner an agent was orphaned from; the removal itself raises it first.
	let agentOrphans: Awaited<ReturnType<typeof runAgentOrphanedOwnerAlerts>> | { error: true } = { error: true };
	try {
		agentOrphans = await runAgentOrphanedOwnerAlerts();
	} catch (err) {
		consoleLog(`Agent orphaned owner alerts failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	// SHIELD: EU AI Act Art. 73 — once per deadline an open serious incident passed without a report.
	let seriousIncidents: Awaited<ReturnType<typeof runIncidentOverdueAlerts>> | { error: true } = { error: true };
	try {
		seriousIncidents = await runIncidentOverdueAlerts();
	} catch (err) {
		consoleLog(`Serious incident overdue alerts failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	// SHIELD: third-party vendor oversight — once per review date, and once per lapse date of a vendor's due diligence.
	let vendors: Awaited<ReturnType<typeof runVendorReminders>> | { error: true } = { error: true };
	try {
		vendors = await runVendorReminders();
	} catch (err) {
		consoleLog(`Vendor reminders failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	// SHIELD: NAIC AIS Program — once per next review day an adopted document passed.
	let aisProgram: Awaited<ReturnType<typeof runAisProgramReminders>> | { error: true } = { error: true };
	try {
		aisProgram = await runAisProgramReminders();
	} catch (err) {
		consoleLog(`AIS program review reminders failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	return Response.json({ day, environments, written, failed, controls, pruned, findings, reviews, intake, impactAssessments, agentReviews, mcpPinned, blueprintDrift, agentDecisionsPruned, inboundDecisionsPruned, botCheckEventsPruned, agentPassportsPruned, agentOrphans, seriousIncidents, vendors, aisProgram });
}
