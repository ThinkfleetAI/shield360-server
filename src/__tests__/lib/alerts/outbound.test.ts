/**
 * @jest-environment node
 *
 * SHIELD: nothing that names who or what an alert is about leaves the
 * platform. A detection alert stores its subject for the in-app view and the
 * AI analyst; every channel's payload — Slack, Teams, email, PagerDuty and
 * webhooks — carries the hashed group key and the counts, never the subject.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { buildMessage } from "@/lib/alerts/delivery";
import { formatEmail, formatPagerDuty, formatSlack, formatTeams, formatWebhook, type AlertMessage } from "@/lib/alerts/channels/format";
import { isIdentifyingAttribute, outboundAttributes } from "@/lib/alerts/outbound";

const SUBJECTS = ["ann.example@corp.example", "ANNS-MACBOOK-PRO", "Ann Example"];

const STORED = {
	id: "evt_1",
	kind: "detection.match",
	severity: "warning",
	status: "firing",
	title: "Sensitive-data blocks spike for one person (27 events)",
	body: "Guard decisions: 27 in 1 hour, above 20.",
	link: "/rule-engine/detections/rule1",
	firedAt: new Date("2026-10-01T12:00:00Z"),
	resolvedAt: null,
	occurrences: 1,
	value: null,
	projectId: "proj_a",
	attributes: {
		ruleId: "rule1",
		detectionKind: "threshold",
		value: 27,
		count: 27,
		groupKey: "0123456789abcdef01234567",
		subjectType: "person",
		subject: SUBJECTS[0],
		hostName: SUBJECTS[1],
		user_name: SUBJECTS[2],
		investigate: true,
	},
};

const payloads = (message: AlertMessage) => ({
	slack: formatSlack(message),
	teams: formatTeams(message),
	email: formatEmail(message),
	pagerduty: formatPagerDuty(message, "R".repeat(32)),
	webhook: formatWebhook(message, new Date("2026-10-01T12:00:01Z")),
});

it("drops identifying keys however they are spelt, and keeps the rest", () => {
	for (const key of ["subject", "subjectType", "userName", "user_name", "hostName", "host-name", "person", "machine", "session_id", "actorEmail"]) {
		expect(isIdentifyingAttribute(key)).toBe(true);
	}
	expect(outboundAttributes(STORED.attributes)).toEqual({ ruleId: "rule1", detectionKind: "threshold", value: 27, count: 27, groupKey: "0123456789abcdef01234567", investigate: true });
	expect(outboundAttributes(null)).toEqual({});
});

it("sends no subject value to any channel, built through delivery", () => {
	const message = buildMessage(STORED, "fire", "dlv_1", "Project A", "https://app.shield360.ai");
	expect(message.attributes).not.toHaveProperty("subject");
	for (const [channel, payload] of Object.entries(payloads(message))) {
		const text = JSON.stringify(payload);
		for (const value of SUBJECTS) expect({ channel, leaked: text.includes(value) }).toEqual({ channel, leaked: false });
	}
	expect(JSON.stringify(payloads(message).webhook)).toContain("0123456789abcdef01234567");
	expect(JSON.stringify(payloads(message).pagerduty)).toContain("0123456789abcdef01234567");
});

it("drops them again in each formatter, for a message built any other way", () => {
	const message = buildMessage(STORED, "fire", "dlv_1", null, "https://app.shield360.ai");
	const raw: AlertMessage = { ...message, attributes: STORED.attributes as AlertMessage["attributes"] };
	for (const [channel, payload] of Object.entries(payloads(raw))) {
		const text = JSON.stringify(payload);
		for (const value of SUBJECTS) expect({ channel, leaked: text.includes(value) }).toEqual({ channel, leaked: false });
	}
});
