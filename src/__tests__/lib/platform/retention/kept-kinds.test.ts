/**
 * SHIELD: sensitive-value reveal — an organization may keep chosen kinds of
 * personal data unmasked (for an audited reveal) while the rest is masked.
 * An environment can only mask more, and masking there masks every kind.
 */
import { effectiveRetention, keptKinds, maskedKinds, parseDataRetention, retentionFromRow, validateRetentionOverride, DEFAULT_DATA_RETENTION } from "@/lib/platform/retention/model";
import { maskPersonalData } from "@/lib/platform/retention/sensitive";
import { retainOtlpRequest } from "@/lib/platform/retention/content";
import { renderCollectorRemoteConfig } from "@/lib/platform/ingest/collector-config";
import { DEFAULT_INGEST_PIPELINE_POLICY } from "@/lib/platform/ingest/pipeline";

const EMAIL = "ada@example.com";
const CARD = "4111" + "1111".repeat(3);
const PHONE = "+1 415 555 0100";

describe("kept kinds", () => {
	it("mask every kind by default, and nothing when masking is off", () => {
		expect(keptKinds(DEFAULT_DATA_RETENTION)).toEqual([]);
		expect(maskedKinds({ maskPii: false })).toEqual([]);
		expect(keptKinds({ maskPii: false })).toHaveLength(5);
	});

	it("read only known kinds from a row and a request", () => {
		expect(retentionFromRow({ maskPii: true, keepKinds: ["phone", "nope", "email"] }).keepKinds).toEqual(["email", "phone"]);
		expect(parseDataRetention({ ...DEFAULT_DATA_RETENTION, keepKinds: ["api_key"] }).ok).toBe(false);
		expect(parseDataRetention({ ...DEFAULT_DATA_RETENTION, keepKinds: "email" }).ok).toBe(false);
	});

	it("are dropped by an environment that masks", () => {
		const org = { ...DEFAULT_DATA_RETENTION, keepKinds: ["email" as const] };
		expect(effectiveRetention(org, {}).keepKinds).toEqual(["email"]);
		expect(effectiveRetention(org, { maskPii: true }).keepKinds).toEqual([]);
		const parsed = validateRetentionOverride({ maskPii: true }, org);
		expect(parsed.ok && parsed.value).toEqual({ maskPii: true });
	});
});

describe("masking by kind", () => {
	const text = `mail ${EMAIL} card ${CARD} call ${PHONE}`;

	it("leaves kept kinds as found and masks the rest", () => {
		// The kinds given are the ones masked: here, everything but the phone number.
		const out = maskPersonalData(text, undefined, ["email", "payment_card"]);
		expect(out).toContain(PHONE);
		expect(out).not.toContain(EMAIL);
		expect(out).not.toContain(CARD);
		expect(maskPersonalData(text, undefined, [])).toBe(text);
		expect(maskPersonalData(text)).not.toContain(EMAIL);
	});

	it("applies to stored content at ingest", () => {
		const request = {
			resourceSpans: [{ scopeSpans: [{ spans: [{ name: "chat", attributes: [{ key: "gen_ai.prompt", value: { stringValue: text } }] }] }] }],
		};
		retainOtlpRequest("traces", request, { ...DEFAULT_DATA_RETENTION, storeContent: true, keepKinds: ["email"] });
		const kept = (request.resourceSpans[0].scopeSpans[0].spans[0].attributes[0].value as { stringValue: string }).stringValue;
		expect(kept).toContain(EMAIL);
		expect(kept).not.toContain(CARD);
	});
});

describe("collector configuration", () => {
	it("tells the collector which kinds to keep", () => {
		expect(renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY, { ...DEFAULT_DATA_RETENTION, keepKinds: ["email", "iban"] })).toContain("keep_kinds: [email, iban]");
		expect(renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY)).toContain("keep_kinds: []");
	});
});
