/**
 * @jest-environment node
 *
 * SHIELD: security drill-down — a live row's raw record: a RASP event opens
 * its replay, a response opens its detail, an Edge request its trace's logs;
 * malformed ids open nothing; evidence lines lose credential values.
 */

import { liveRecordHref, maskCredentials, responseTargetActorHref, wafClientHref } from "@/lib/security/drill/record-links";

const at = "2027-02-15T10:00:00.000Z";

describe("liveRecordHref", () => {
	it("opens the RASP event, the response action, or the request logs", () => {
		expect(liveRecordHref({ id: `rasp:${"a".repeat(32)}`, at, app: "shop" })).toEqual({ kind: "event", href: `/detections/event/${"a".repeat(32)}?source=rasp&app=shop&at=${encodeURIComponent(at)}` });
		expect(liveRecordHref({ id: "rules:act_1", at })?.href).toBe("/security/rules?trigger=threshold&action=act_1");
		// SHIELD: security event page — an Edge row with a full trace id opens its event's page.
		expect(liveRecordHref({ id: `edge:${"b".repeat(32)}:${at}`, at, app: "shop" })).toEqual({ kind: "event", href: `/detections/event/${"b".repeat(32)}?source=waf&app=shop&at=${encodeURIComponent(at)}` });
		// A short (64-bit) trace id is no event address: it opens the request's logs.
		const logs = liveRecordHref({ id: `edge:${"b".repeat(16)}:${at}`, at });
		expect(logs?.kind).toBe("logs");
		expect(logs?.href).toContain(`logTrace=${"b".repeat(16)}`);
	});

	it("opens nothing for malformed ids", () => {
		expect(liveRecordHref({ id: "rasp:not-an-id", at })).toBeNull();
		expect(liveRecordHref({ id: "rules:../x", at })).toBeNull();
		expect(liveRecordHref({ id: "agents:x", at })).toBeNull();
	});
});

describe("other links", () => {
	it("open the investigation only for client targets", () => {
		expect(responseTargetActorHref("client_ip", "203.0.113.7")).toBe("/security/investigate?ip=203.0.113.7");
		expect(responseTargetActorHref("client_ip", "203.0.113.0/24")).toBe("/security/investigate?network=203.0.113.0%2F24");
		expect(responseTargetActorHref("asn", "AS64500")).toBeNull();
		expect(wafClientHref("203.0.113.7", "7d")).toBe("/security/waf?client=203.0.113.7&window=7d");
	});

	it("hide credential values in evidence lines", () => {
		const out = maskCredentials("curl -H 'Authorization: Bearer abcdefghijk123' --password=hunter2 token=xyz");
		expect(out).not.toContain("abcdefghijk123");
		expect(out).not.toContain("hunter2");
		expect(out).not.toContain("xyz");
		expect(maskCredentials("connect 10.0.0.1:443")).toBe("connect 10.0.0.1:443");
	});
});
