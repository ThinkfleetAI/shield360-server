/**
 * @jest-environment node
 *
 * SHIELD: code security alerts — which findings alert, the one alert per
 * target and scan, its severity, and that a failure never throws.
 */
const mockEmit = jest.fn();
const mockPlace = jest.fn();
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: (...a: unknown[]) => mockEmit(...a) }));
jest.mock("@/lib/alerts/place", () => ({ ...jest.requireActual("@/lib/alerts/place"), alertPlaceOfTenant: (...a: unknown[]) => mockPlace(...a) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { CODE_FINDING_ALERT_KIND, newSeriousFindings, notifyNewCodeFindings } from "@/lib/security/code/alerts";
import { alertKinds } from "@/lib/alerts/kinds";
import * as m from "@/constants/messages/en";

type F = Parameters<typeof newSeriousFindings>[0][number];
const f = (fingerprint: string, severity: F["severity"], extra: Partial<F> = {}): F => ({
	kind: "vulnerability",
	fingerprint,
	ruleId: `GHSA-${fingerprint}`,
	severity,
	packageName: "next",
	packageVersion: "16.3.4",
	fixedVersion: "16.4.1",
	file: "",
	line: null,
	...extra,
});
const target = { app: "base316-saas", targetType: "runtime" as const, targetName: "base316-saas" };
const place = { organisationId: "org_1", projectId: "proj_1", databaseConfigId: "cfg_a" };

beforeEach(() => {
	jest.clearAllMocks();
	mockPlace.mockResolvedValue(place);
	mockEmit.mockResolvedValue(undefined);
});

describe("newSeriousFindings", () => {
	it("keeps critical and high findings not already known, once each, critical first", () => {
		const out = newSeriousFindings([f("h1", "HIGH"), f("c1", "CRITICAL"), f("m1", "MEDIUM"), f("old", "CRITICAL"), f("c1", "CRITICAL"), f("l1", "LOW")], new Set(["old"]));
		expect(out.map((x) => x.fingerprint)).toEqual(["c1", "h1"]);
	});

	it("never alerts on a cost finding, whatever its severity", () => {
		expect(newSeriousFindings([f("k1", "HIGH", { kind: "cost", ruleId: "cost.db-query-in-loop" })], new Set())).toEqual([]);
	});
});

describe("notifyNewCodeFindings", () => {
	it("raises one critical alert per scan, linked to the scan, listing at most five", async () => {
		const fresh = [f("c1", "CRITICAL"), ...Array.from({ length: 6 }, (_, i) => f(`h${i}`, "HIGH", { fixedVersion: null }))];
		await notifyNewCodeFindings("cfg_a", target, "scan_1", fresh);
		expect(mockEmit).toHaveBeenCalledTimes(1);
		const alert = mockEmit.mock.calls[0][0];
		expect(alert).toMatchObject({
			...place,
			kind: CODE_FINDING_ALERT_KIND,
			severity: "critical",
			title: m.CODE_FINDING_ALERT_TITLE("base316-saas", 1, 6),
			link: "/security/vulnerabilities?tab=code&scan=scan_1",
			attributes: { app: "base316-saas", targetType: "runtime", scanId: "scan_1", critical: 1, high: 6 },
		});
		expect(alert.dedupeKey).toBe("code_security.finding:proj_1:base316-saas:runtime:base316-saas:scan_1");
		const lines = alert.body.split("\n");
		expect(lines[1]).toBe(m.CODE_FINDING_ALERT_LINE_FIX("GHSA-c1", "next@16.3.4", "16.4.1"));
		expect(lines[2]).toBe(m.CODE_FINDING_ALERT_LINE("GHSA-h0", "next@16.3.4"));
		expect(lines.at(-1)).toBe(m.CODE_FINDING_ALERT_MORE(2));
	});

	it("is a warning when every new finding is high", async () => {
		await notifyNewCodeFindings("cfg_a", target, "scan_1", [f("h1", "HIGH")]);
		expect(mockEmit.mock.calls[0][0].severity).toBe("warning");
		expect(mockEmit.mock.calls[0][0].title).toBe(`base316-saas: 1 new high code security finding`);
	});

	it("names a file for a finding that is not a package", async () => {
		await notifyNewCodeFindings("cfg_a", target, "scan_1", [f("s1", "CRITICAL", { kind: "secret", packageName: null, packageVersion: null, fixedVersion: null, file: ".env", line: 3, ruleId: "aws-access-key" })]);
		expect(mockEmit.mock.calls[0][0].body.split("\n")[1]).toBe(m.CODE_FINDING_ALERT_LINE("aws-access-key", ".env:3"));
	});

	it("raises nothing without new findings or without a place", async () => {
		await notifyNewCodeFindings("cfg_a", target, "scan_1", []);
		mockPlace.mockResolvedValueOnce(null);
		await notifyNewCodeFindings("cfg_a", target, "scan_1", [f("c1", "CRITICAL")]);
		expect(mockEmit).not.toHaveBeenCalled();
	});

	it("never throws when emitting fails", async () => {
		mockEmit.mockRejectedValueOnce(new Error("db down"));
		await expect(notifyNewCodeFindings("cfg_a", target, "scan_1", [f("c1", "CRITICAL")])).resolves.toBeUndefined();
	});

	it("is a listed kind with a description", () => {
		expect(alertKinds().find((k) => k.kind === CODE_FINDING_ALERT_KIND)).toMatchObject({ source: "event", defaultSeverity: "critical" });
	});
});
