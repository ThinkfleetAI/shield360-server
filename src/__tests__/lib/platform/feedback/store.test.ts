jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(async () => ({ err: null, data: true })) }));
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn() }));

import { dataCollector } from "@/lib/platform/common";
import { parseFeedback, type FeedbackInput } from "@/lib/platform/feedback/model";
import { feedbackIdentityHash, feedbackRow, recordFeedback, type FeedbackDeps } from "@/lib/platform/feedback/store";
import { DEFAULT_DATA_RETENTION } from "@/lib/platform/retention/model";

// SHIELD: user feedback — data minimisation. Nothing an end user wrote is
// kept unless the organisation stores free text; nobody is kept by name.

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const NOW = new Date("2026-10-29T12:00:00Z");
const SECRET = ["sk", "proj", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6"].join("-");

function input(over: Record<string, unknown> = {}): FeedbackInput {
	const parsed = parseFeedback({ traceId: TRACE, score: -1, ...over });
	if (!parsed.ok) throw new Error(`bad input: ${parsed.field}`);
	return parsed.value;
}

function deps(settings: Partial<typeof DEFAULT_DATA_RETENTION> = {}, organisationId: string | null = "org_a"): FeedbackDeps {
	return {
		policyFor: async (tenantId) => ({
			tenantId,
			organisationId,
			settings: { ...DEFAULT_DATA_RETENTION, ...settings },
			contentCapture: "metadata_only",
		}),
		hashKeyFor: async () => "k".repeat(64),
		now: () => NOW,
		newId: () => "fb-1",
	};
}

describe("feedbackRow", () => {
	it("keeps the score, ids, app and release, but not the comment, by default", async () => {
		const row = await feedbackRow("cfg_a", input({ comment: "This answer was wrong", app: "checkout", release: "2.0.0" }), deps());
		expect(row).toMatchObject({
			database_config_id: "cfg_a",
			feedback_id: "fb-1",
			trace_id: TRACE,
			score: -1,
			scale: "thumbs",
			normalised: 0,
			comment: "",
			comment_withheld: 1,
			service_name: "checkout",
			service_version: "2.0.0",
			created_at: "2026-10-29 12:00:00.000",
		});
	});

	it("keeps the comment when free text is stored, with secrets and personal data masked", async () => {
		const row = await feedbackRow("cfg_a", input({ comment: `my key ${SECRET} mail me at jane@example.com` }), deps({ storeFreeText: true }));
		expect(row.comment_withheld).toBe(0);
		expect(row.comment).toContain("my key");
		expect(row.comment).not.toContain(SECRET);
		expect(row.comment).not.toContain("jane@example.com");
	});

	it("keeps end users and their tenants only as a keyed hash", async () => {
		const row = await feedbackRow("cfg_a", input({ userId: "user-42", tenantId: "acme" }), deps());
		expect(row.user_hash).toBe(feedbackIdentityHash("k".repeat(64), "user", "user-42"));
		expect(row.user_hash).toMatch(/^[0-9a-f]{32}$/);
		expect(row.tenant_hash).not.toBe(row.user_hash);
		expect(JSON.stringify(row)).not.toContain("user-42");
		expect(JSON.stringify(row)).not.toContain("acme");
	});

	it("keeps no hash at all without the organisation's key", async () => {
		const row = await feedbackRow("cfg_a", input({ userId: "user-42" }), deps({}, null));
		expect(row.user_hash).toBe("");
		expect(feedbackIdentityHash("", "user", "user-42")).toBe("");
	});

	it("masks secrets in metadata whatever the setting", async () => {
		const row = await feedbackRow("cfg_a", input({ metadata: { note: `token ${SECRET}`, plan: "pro" } }), deps());
		expect(row.metadata.plan).toBe("pro");
		expect(row.metadata.note).not.toContain(SECRET);
	});

	it("uses the application's own feedback id, so a resend replaces the rating", async () => {
		const row = await feedbackRow("cfg_a", input({ feedbackId: "user-42:turn-7" }), deps());
		expect(row.feedback_id).toBe("user-42:turn-7");
	});

	it("refuses to write without a tenant", async () => {
		await expect(feedbackRow("", input(), deps())).rejects.toThrow(/tenant/);
	});
});

describe("recordFeedback", () => {
	it("writes the row into the tenant's own database", async () => {
		const result = await recordFeedback("cfg_a", input(), deps());
		expect(result).toEqual({ id: "fb-1", commentKept: false });
		expect(dataCollector).toHaveBeenCalledWith(
			expect.objectContaining({ table: "shield360_feedback", format: "JSONEachRow", values: [expect.objectContaining({ database_config_id: "cfg_a" })] }),
			"insert",
			"cfg_a"
		);
	});

	it("throws when the write fails", async () => {
		(dataCollector as jest.Mock).mockResolvedValueOnce({ err: "boom" });
		await expect(recordFeedback("cfg_a", input(), deps())).rejects.toThrow("boom");
	});
});
