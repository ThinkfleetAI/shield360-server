import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { isAlertSeverity, isValidKind, severityAtLeast, type AlertSeverity } from "@/lib/alerts/kinds";
import { AlertError, type AlertScope } from "@/lib/alerts/scope";
import { RULE_TYPE_DEFINITIONS, isRuleType } from "@/lib/alerts/rules/types";
import { cooledDown } from "@/lib/alerts/rules/evaluate";
import { eventRuleMatches } from "@/lib/alerts/routing";
import { parseQuietHours, quietUntil } from "@/lib/alerts/quiet-hours";
import { holdOf, isSnoozed, loadWindows } from "@/lib/alerts/holds";
import { buildMessage } from "@/lib/alerts/delivery";
import { sendToChannel, type SendDeps } from "@/lib/alerts/channels/send";
import type { ExplainChannel, ExplainReasonCode, ExplainResult, ExplainRule } from "@/lib/alerts/silences-shared";

// SHIELD: "why didn't I get paged?" — explains, rule by rule, where an alert
// would be sent in the caller's project and why not, without sending
// anything. The alert is either one in the inbox (alertId) or made up (kind
// and severity). The checks are the ones routing and the rule evaluator make:
// the rule is on, its kinds and minimum severity (event rules) or its own kind
// (threshold rules), its channels, then what holds a notification back — a
// snooze, a flapping rule, a maintenance window, the rule's repeat interval —
// and quiet hours, which only delay it.
//
// explainSend sends a made-up alert of that kind and severity to one channel
// for real; it needs the same permission as a channel test.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export type ExplainInput = { alertId: string | null; kind: string; severity: AlertSeverity };

type AlertForExplain = {
	id: string;
	ruleId: string | null;
	kind: string;
	severity: string;
	organisationId: string;
	projectId: string | null;
	snoozedUntil: Date | null;
};

function requireProject(scope: AlertScope, projectId: unknown) {
	if (projectId !== undefined && projectId !== null && projectId !== scope.projectId) {
		throw new AlertError(getMessage().ALERT_EXPLAIN_OTHER_PROJECT, 400);
	}
}

async function readInput(scope: AlertScope, body: unknown): Promise<{ input: ExplainInput; alert: AlertForExplain | null }> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new AlertError(m.ALERT_INVALID_BODY, 400);
	const raw = body as Record<string, unknown>;
	requireProject(scope, raw.projectId);
	if (raw.alertId !== undefined && raw.alertId !== null) {
		if (typeof raw.alertId !== "string" || !ID.test(raw.alertId)) throw new AlertError(m.ALERT_NOT_FOUND, 404);
		const alert = await prisma.alertEvent.findFirst({
			where: { id: raw.alertId, organisationId: scope.organisationId, OR: [{ projectId: scope.projectId }, { projectId: null }] },
		});
		if (!alert) throw new AlertError(m.ALERT_NOT_FOUND, 404);
		const severity = isAlertSeverity(alert.severity) ? alert.severity : "warning";
		return { input: { alertId: alert.id, kind: alert.kind, severity }, alert: { ...alert, snoozedUntil: alert.snoozedUntil ?? null } };
	}
	if (!isValidKind(raw.kind)) throw new AlertError(m.ALERT_EXPLAIN_INVALID_KIND, 400);
	if (!isAlertSeverity(raw.severity)) throw new AlertError(m.ALERT_INVALID_SEVERITY, 400);
	return { input: { alertId: null, kind: raw.kind, severity: raw.severity }, alert: null };
}

/** A time for a reason: "2026-10-16 22:00 UTC". */
const at = (date: Date | null) => (date ? `${date.toISOString().slice(0, 16).replace("T", " ")} UTC` : "");

export async function explainRouting(scope: AlertScope, body: unknown, now = new Date()): Promise<ExplainResult> {
	const m = getMessage();
	const { input, alert } = await readInput(scope, body);
	const [rules, channels, windows] = await Promise.all([
		prisma.alertRule.findMany({ where: { organisationId: scope.organisationId, projectId: scope.projectId }, orderBy: [{ createdAt: "asc" }] }),
		prisma.alertChannel.findMany({ where: { organisationId: scope.organisationId }, select: { id: true, name: true, type: true, enabled: true } }),
		loadWindows(scope.organisationId, [scope.projectId]),
	]);
	const channelsOf = (ids: string[]): ExplainChannel[] =>
		ids.map((id) => channels.find((c) => c.id === id)).filter((c): c is ExplainChannel => !!c).map((c) => ({ id: c.id, name: c.name, type: c.type, enabled: c.enabled }));

	const results: ExplainRule[] = rules.map((rule) => {
		const reasons: ExplainRule["reasons"] = [];
		const add = (code: ExplainReasonCode, message: string) => reasons.push({ code, message });
		// A threshold rule raises its alerts at its own severity.
		let severity: AlertSeverity = input.severity;
		if (rule.type === "event") {
			const params = (rule.params || {}) as { kinds?: string[]; minSeverity?: string };
			const kinds = Array.isArray(params.kinds) ? params.kinds : [];
			if (!kinds.includes("*") && !kinds.includes(input.kind)) add("kind_mismatch", m.ALERT_EXPLAIN_KIND_MISMATCH(input.kind));
			else if (!eventRuleMatches(rule.params, input)) {
				add("below_min_severity", m.ALERT_EXPLAIN_BELOW_MIN_SEVERITY(isAlertSeverity(params.minSeverity) ? params.minSeverity : "info"));
			}
		} else {
			const kind = isRuleType(rule.type) ? RULE_TYPE_DEFINITIONS[rule.type].kind : null;
			if (kind !== input.kind) add("kind_mismatch", m.ALERT_EXPLAIN_KIND_MISMATCH(input.kind));
			else if (alert && alert.ruleId !== rule.id) add("not_this_rule", m.ALERT_EXPLAIN_NOT_THIS_RULE);
			if (!alert && isAlertSeverity(rule.severity)) severity = rule.severity;
		}
		if (!rule.enabled) add("disabled", m.ALERT_EXPLAIN_DISABLED);
		const ruleChannels = channelsOf(rule.channelIds);
		const escalation =
			rule.escalateAfterMinutes && rule.escalationChannelIds?.length
				? { afterMinutes: rule.escalateAfterMinutes, repeatMinutes: rule.escalationRepeatMinutes ?? null, channels: channelsOf(rule.escalationChannelIds) }
				: null;
		const base = { ruleId: rule.id, name: rule.name, type: rule.type, enabled: rule.enabled, channels: ruleChannels, escalation, deferredUntil: null };
		if (reasons.length) return { ...base, matched: false, outcome: "no", reasons } satisfies ExplainRule;

		if (!ruleChannels.length) add("no_channels", m.ALERT_EXPLAIN_NO_CHANNELS);
		else if (!ruleChannels.some((c) => c.enabled)) add("channels_disabled", m.ALERT_EXPLAIN_CHANNELS_DISABLED);
		if (reasons.length) return { ...base, matched: true, outcome: "no", reasons } satisfies ExplainRule;

		const target = {
			id: alert?.id ?? "explain",
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			kind: input.kind,
			severity,
			snoozedUntil: alert?.snoozedUntil ?? null,
		};
		const hold = holdOf(target, { ruleId: rule.id, projectId: rule.projectId, flapping: !!rule.flapping }, windows, now);
		if (hold?.reason === "snoozed") add("snoozed", m.ALERT_EXPLAIN_SNOOZED(at(hold.until)));
		else if (hold?.reason === "flapping") add("flapping", m.ALERT_EXPLAIN_FLAPPING);
		else if (hold?.reason === "maintenance") add("maintenance", m.ALERT_EXPLAIN_MAINTENANCE(hold.windowName || "", at(hold.until)));
		if (!hold && rule.type !== "event" && !cooledDown(rule, now)) {
			const until = new Date(rule.lastNotifiedAt!.getTime() + rule.cooldownMinutes * 60_000);
			add("cooldown", m.ALERT_EXPLAIN_COOLDOWN(at(until)));
		}
		if (reasons.length) return { ...base, matched: true, outcome: "held", reasons } satisfies ExplainRule;

		const quiet = severity === "critical" ? null : parseQuietHours(rule.quietHours);
		const until = quiet ? quietUntil(quiet, now) : null;
		if (until) {
			add("quiet_hours", m.ALERT_EXPLAIN_QUIET_HOURS(at(until)));
			return { ...base, matched: true, outcome: "deferred", deferredUntil: until.toISOString(), reasons } satisfies ExplainRule;
		}
		add("matched", m.ALERT_EXPLAIN_MATCHED);
		return { ...base, matched: true, outcome: "now", reasons } satisfies ExplainRule;
	});

	const channelIds = Array.from(
		new Set(results.filter((r) => r.outcome === "now" || r.outcome === "deferred").flatMap((r) => r.channels.filter((c) => c.enabled).map((c) => c.id)))
	);
	return { at: now.toISOString(), event: { ...input, projectId: scope.projectId }, rules: results, channelIds };
}

/** Sends a made-up alert of this kind and severity to one of the organisation's channels, for real. */
export async function explainSend(scope: AlertScope, body: unknown, deps: SendDeps = {}, now = new Date()): Promise<{ ok: boolean; error: string | null }> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new AlertError(m.ALERT_INVALID_BODY, 400);
	const raw = body as Record<string, unknown>;
	requireProject(scope, raw.projectId);
	if (!isValidKind(raw.kind)) throw new AlertError(m.ALERT_EXPLAIN_INVALID_KIND, 400);
	if (!isAlertSeverity(raw.severity)) throw new AlertError(m.ALERT_INVALID_SEVERITY, 400);
	if (typeof raw.channelId !== "string" || !ID.test(raw.channelId)) throw new AlertError(m.ALERT_CHANNEL_NOT_FOUND, 404);
	const channel = await prisma.alertChannel.findFirst({ where: { id: raw.channelId, organisationId: scope.organisationId } });
	if (!channel) throw new AlertError(m.ALERT_CHANNEL_NOT_FOUND, 404);
	const project = await prisma.project.findUnique({ where: { id: scope.projectId }, select: { name: true } }).catch(() => null);
	const message = buildMessage(
		{
			id: `explain-${channel.id}-${now.getTime()}`,
			kind: raw.kind,
			severity: raw.severity,
			status: "firing",
			title: m.ALERT_EXPLAIN_SEND_TITLE(raw.kind),
			body: m.ALERT_EXPLAIN_SEND_BODY(channel.name),
			link: "/alerts/routing",
			firedAt: now,
			resolvedAt: null,
			occurrences: 1,
			value: null,
			projectId: scope.projectId,
			attributes: {},
		},
		"test",
		`explain-${now.getTime()}`,
		project?.name ?? null
	);
	const result = await sendToChannel(channel, message, deps);
	return { ok: result.ok, error: result.ok ? null : result.error ?? m.ALERT_DELIVERY_UNREACHABLE };
}
