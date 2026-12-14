/**
 * @jest-environment node
 */
// What each destination receives: Splunk HEC, Sentinel rows, Datadog logs,
// the Elasticsearch bulk body, the signed webhook, S3 objects, CEF and the
// RFC 5424 syslog frame.
import { createHmac } from "crypto";
import { gunzipSync } from "zlib";
import {
	cefHeader,
	cefMessage,
	cefValue,
	chunkByBytes,
	datadogBodies,
	datadogLog,
	elasticBulkBody,
	elasticBulkFailures,
	s3Objects,
	SENTINEL_MAX_BYTES,
	sentinelBodies,
	sentinelRecord,
	splunkBody,
	splunkEvent,
	syslogFrame,
	verifyWebhookSignature,
	webhookBody,
	webhookSignature,
} from "@/lib/platform/siem/formats";
import { guardEventToOcsf, testEvent } from "@/lib/platform/siem/ocsf";
import type { SecurityEvent } from "@/lib/platform/siem/types";

const CTX = { organisationId: "org_1", projectId: "proj_1", databaseConfigId: "cfg_1", environment: "production" };

function guard(id: string, occurredMs = 1759060800123, action = "block"): SecurityEvent {
	return guardEventToOcsf(
		{
			event_id: id,
			occurred_ms: occurredMs,
			action,
			source: "coding_agent",
			client: "claude-code",
			kinds: "api_key",
			tool: "Bash",
			user_name: "ana",
			host_name: "ana-mac",
			findings: JSON.stringify([{ kind: "api_key", masked: "sk-...aaaa", fingerprint: "0123456789abcdef" }]),
		},
		CTX
	);
}

const EVENTS = [guard("e1"), guard("e2", 1759060860000, "redact")];

describe("Splunk HEC", () => {
	it("wraps each OCSF event in an HEC envelope with time, host, sourcetype and index", () => {
		const e = splunkEvent(EVENTS[0], { sourcetype: "shield360:ocsf", index: "security" });
		expect(e).toMatchObject({
			time: 1759060800.123,
			host: "ana-mac",
			source: "shield360",
			sourcetype: "shield360:ocsf",
			index: "security",
			fields: { shield360_event_id: EVENTS[0].id, shield360_category: "data_protection", shield360_organisation_id: "org_1", shield360_project_id: "proj_1" },
		});
		expect(e.event).toBe(EVENTS[0].ocsf);
	});

	it("omits the index when none is set, and sends one JSON object per line", () => {
		const body = splunkBody(EVENTS, {});
		const lines = body.split("\n").map((l) => JSON.parse(l));
		expect(lines).toHaveLength(2);
		expect(lines[0]).not.toHaveProperty("index");
		expect(lines[0].sourcetype).toBe("shield360:ocsf");
	});
});

describe("Microsoft Sentinel", () => {
	it("flattens to typed columns with TimeGenerated and the OCSF record as a dynamic column", () => {
		expect(sentinelRecord(EVENTS[0])).toMatchObject({
			TimeGenerated: "2025-09-28T12:00:00.123Z",
			EventId: EVENTS[0].id,
			Category: "data_protection",
			Kind: "guard.blocked",
			Severity: "high",
			ClassUid: 2004,
			ClassName: "Detection Finding",
			UserName: "ana",
			DeviceHostname: "ana-mac",
			OrganisationId: "org_1",
			ProjectId: "proj_1",
			Environment: "production",
			Ocsf: EVENTS[0].ocsf,
		});
	});

	it("sends JSON arrays, split so no call exceeds the 1 MB API limit", () => {
		const bodies = sentinelBodies(EVENTS);
		expect(bodies).toHaveLength(1);
		expect(JSON.parse(bodies[0])).toHaveLength(2);
		const many = Array.from({ length: 1500 }, (_, i) => guard(`e${i}`));
		const split = sentinelBodies(many);
		expect(split.length).toBeGreaterThan(1);
		for (const b of split) expect(Buffer.byteLength(b)).toBeLessThanOrEqual(SENTINEL_MAX_BYTES);
		expect(split.reduce((n, b) => n + JSON.parse(b).length, 0)).toBe(1500);
	});
});

describe("Datadog", () => {
	it("sends logs with source, service, tags, status and the OCSF record", () => {
		const log = datadogLog(EVENTS[0], { service: "sec", tags: "team:soc, bad tag!,env2:x" });
		expect(log).toMatchObject({
			ddsource: "shield360",
			service: "sec",
			hostname: "ana-mac",
			message: EVENTS[0].summary,
			status: "error",
			evt: { id: EVENTS[0].id, name: "guard.blocked", category: "data_protection" },
		});
		expect(log.ddtags).toBe("shield360_category:data_protection,severity:high,env:production,team:soc,env2:x");
		expect(log.ocsf).toBe(EVENTS[0].ocsf);
	});

	it("caps a request at 1000 entries", () => {
		const many = Array.from({ length: 2500 }, (_, i) => guard(`e${i}`));
		const bodies = datadogBodies(many, {});
		expect(bodies.map((b) => JSON.parse(b).length)).toEqual([1000, 1000, 500]);
	});
});

describe("Elasticsearch _bulk", () => {
	it("creates each event with its stable id, so a resend is a harmless conflict", () => {
		const body = elasticBulkBody(EVENTS, "shield360-security");
		expect(body.endsWith("\n")).toBe(true);
		const lines = body.trim().split("\n").map((l) => JSON.parse(l));
		expect(lines).toHaveLength(4);
		expect(lines[0]).toEqual({ create: { _index: "shield360-security", _id: EVENTS[0].id } });
		expect(lines[1]).toMatchObject({ "@timestamp": EVENTS[0].time, event: { id: EVENTS[0].id, kind: "alert", category: "data_protection" }, ocsf: EVENTS[0].ocsf });
	});

	it("treats created and already-present items as delivered, anything else as a failure", () => {
		expect(elasticBulkFailures({ errors: false, items: [{ create: { status: 201 } }] })).toEqual([]);
		expect(elasticBulkFailures({ errors: true, items: [{ create: { status: 201 } }, { create: { status: 409, error: { type: "version_conflict_engine_exception" } } }] })).toEqual([]);
		expect(elasticBulkFailures({ errors: true, items: [{ create: { status: 400, error: { type: "mapper_parsing_exception" } } }] })).toEqual([
			{ status: 400, type: "mapper_parsing_exception" },
		]);
		expect(elasticBulkFailures("not json")).toEqual([{ status: 502, type: "unexpected_response" }]);
	});
});

describe("webhook", () => {
	// A made-up signing secret for these deliveries.
	const SECRET = ["test", "signing", "secret", "0123456789abcdef"].join("-");

	it("sends NDJSON, one OCSF event per line", () => {
		const body = webhookBody(EVENTS);
		const lines = body.trim().split("\n").map((l) => JSON.parse(l));
		expect(lines.map((l) => l.metadata.uid)).toEqual(EVENTS.map((e) => e.id));
	});

	it("signs the timestamp and body with HMAC-SHA256", () => {
		const body = webhookBody(EVENTS);
		const header = webhookSignature(SECRET, body, 1759060800);
		const expected = createHmac("sha256", SECRET).update(`1759060800.${body}`).digest("hex");
		expect(header).toBe(`t=1759060800,v1=${expected}`);
	});

	it("verifies a genuine delivery and refuses a tampered, replayed or wrongly keyed one", () => {
		const body = webhookBody(EVENTS);
		const header = webhookSignature(SECRET, body, 1759060800);
		expect(verifyWebhookSignature(SECRET, body, header, 1759060860)).toBe(true);
		expect(verifyWebhookSignature(SECRET, body + " ", header, 1759060860)).toBe(false);
		expect(verifyWebhookSignature(SECRET, body, header, 1759060800 + 3600)).toBe(false);
		expect(verifyWebhookSignature(SECRET + "x", body, header, 1759060860)).toBe(false);
		expect(verifyWebhookSignature(SECRET, body, "garbage", 1759060860)).toBe(false);
	});
});

describe("Amazon S3", () => {
	it("writes gzip NDJSON partitioned by the UTC day the events happened", () => {
		const nextDay = guard("e3", Date.parse("2025-09-29T00:00:01Z"));
		const objects = s3Objects([...EVENTS, nextDay], "logs/shield360");
		expect(objects.map((o) => o.key.replace(/-[0-9a-f]{16}\.ndjson\.gz$/, ""))).toEqual([
			"logs/shield360/year=2025/month=09/day=28/shield360-20250928T120000Z",
			"logs/shield360/year=2025/month=09/day=29/shield360-20250929T000001Z",
		]);
		const lines = gunzipSync(objects[0].body).toString("utf8").trim().split("\n").map((l) => JSON.parse(l));
		expect(lines.map((l) => l.metadata.uid)).toEqual(EVENTS.map((e) => e.id));
		expect(objects.map((o) => o.events)).toEqual([2, 1]);
	});

	it("names an object after the events it holds, so a retry overwrites it", () => {
		expect(s3Objects(EVENTS)[0].key).toBe(s3Objects(EVENTS)[0].key);
		expect(s3Objects(EVENTS)[0].key).not.toBe(s3Objects([EVENTS[0]])[0].key);
	});
});

describe("CEF and syslog", () => {
	it("escapes CEF header and extension values", () => {
		expect(cefHeader("a|b\\c\nd")).toBe("a\\|b\\\\c d");
		expect(cefValue("x=y\\z\nw")).toBe("x\\=y\\\\z\\nw");
	});

	it("builds a CEF record with the event id, category, user, host and severity", () => {
		const cef = cefMessage(EVENTS[0]);
		expect(cef.startsWith("CEF:0|Shield360|Shield360|1.0|guard.blocked|")).toBe(true);
		expect(cef).toContain("|8|rt=1759060800123 ");
		expect(cef).toContain(`externalId=${EVENTS[0].id}`);
		expect(cef).toContain("cat=data_protection");
		expect(cef).toContain("act=Denied");
		expect(cef).toContain("suser=ana");
		expect(cef).toContain("shost=ana-mac");
		expect(cef).toContain("cs1Label=organisationId cs1=org_1");
		expect(cef).toContain("cn1Label=ocsfClassUid cn1=2004");
	});

	it("frames RFC 5424 messages with octet counting for TLS", () => {
		const frame = syslogFrame(EVENTS[0], "cef");
		const [len, ...rest] = frame.split(" ");
		const message = rest.join(" ");
		expect(Buffer.byteLength(message)).toBe(Number(len));
		// Facility 13 (log audit) × 8 + severity 3 (error) for a high-severity event.
		expect(message.startsWith(`<107>1 ${EVENTS[0].time} shield360 shield360 - data_protection - CEF:0|`)).toBe(true);
		const json = syslogFrame(testEvent({ organisationId: "o" }, "d", 0), "json");
		expect(json).toMatch(/^\d+ <110>1 1970-01-01T00:00:00.000Z shield360 shield360 - test - \{/);
	});
});

describe("chunking", () => {
	it("never exceeds the byte or item bound, and keeps every item", () => {
		const items = Array.from({ length: 10 }, (_, i) => "x".repeat(i + 1));
		const chunks = chunkByBytes(items, (s) => s.length, 12, 3);
		for (const c of chunks) {
			expect(c.length).toBeLessThanOrEqual(3);
			if (c.length > 1) expect(c.reduce((n, s) => n + s.length, 0)).toBeLessThanOrEqual(12);
		}
		expect(chunks.flat()).toEqual(items);
	});
});
