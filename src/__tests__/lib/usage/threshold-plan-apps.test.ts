/**
 * @jest-environment node
 *
 * SHIELD: app limits (SaaS) — the usage job's 90% and 100% warnings still
 * apply to a hosted plan's production apps, and say what happens past 100%
 * (a new app is refused; no buffer, no true-up). A licence keeps its buffer.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { thresholdAlert } from "@/lib/usage/job";

const base = { organisationId: "org-1", meter: "apps" as const, used: 3, allowed: 3, month: "2026-10", scope: "organisation" as const };

it("warns a hosted plan at 100% that a new app will be refused", () => {
	const alert = thresholdAlert({ ...base, threshold: 100, source: "plan" });
	expect(alert).toEqual(expect.objectContaining({ kind: "usage.threshold", link: "/settings/billing", dedupeKey: "usage:organisation:apps:2026-10:100" }));
	expect(alert.body).toContain("a new production app's AI telemetry is refused");
	expect(alert.body).not.toContain("true-up");
});

it("keeps the licence's buffer and true-up wording", () => {
	const alert = thresholdAlert({ ...base, threshold: 90, source: "license" });
	expect(alert.body).toContain("true-up");
	expect(alert.link).toBe("/settings/license");
});
