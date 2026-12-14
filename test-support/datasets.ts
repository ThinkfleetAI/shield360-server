import type { Dataset } from "@/lib/platform/datasets/types";
import { missingItems } from "@/lib/platform/datasets/types";

// SHIELD: dataset registry — a dataset as the store returns it, governed
// unless a patch says otherwise. Its free text carries markers the evidence
// tests look for, to prove free text never leaves the register.

export const FREE_TEXT_MARKERS = ["ORIGIN-MARK", "METHOD-MARK", "LEGAL-MARK", "QUALITY-MARK", "PREP-MARK", "RETENTION-MARK", "DESC-MARK"];

export function sampleDataset(patch: Partial<Dataset> = {}): Dataset {
	const base: Omit<Dataset, "missing"> = {
		id: "ds_1",
		name: "Support tickets 2025",
		purpose: "rag",
		usage: "grounds",
		description: "DESC-MARK",
		ownerUserId: "user_owner",
		sourceType: "internal",
		origin: "ORIGIN-MARK zendesk",
		collectionMethod: "METHOD-MARK nightly export",
		collectedFrom: "2025-01-01",
		collectedTo: "2025-12-31",
		license: "Internal use only",
		legalBasis: "legitimate_interests",
		legalNotes: "LEGAL-MARK LIA ref 7",
		dataClasses: ["customer", "pii"],
		sensitiveKinds: ["email"],
		personalData: true,
		specialCategories: false,
		quality: {
			relevance: "QUALITY-MARK relevant",
			representativeness: "all regions",
			errors: "sampled 200",
			completeness: "98%",
			bias: "language skew checked",
			biasMitigation: "reweighted",
		},
		preparation: "PREP-MARK deduplicated",
		qualityExaminedAt: "2026-09-01",
		retention: "RETENTION-MARK 24 months",
		version: "2025.12",
		checksum: "a".repeat(64),
		location: "s3://bucket/tickets/2025",
		systems: [{ key: "otel:support", name: "Support bot" }],
		dictionaryTables: ["tickets"],
		lineageSources: [],
		externalConsumerData: false,
		sensitiveAttributes: [],
		privacyNotice: "",
		npiPresent: null,
		status: "approved",
		proposedByUserId: "user_a",
		approvedByUserId: "user_b",
		approvedAt: "2026-09-02T00:00:00.000Z",
		retiredAt: null,
		createdAt: "2026-09-01T00:00:00.000Z",
		updatedAt: "2026-09-02T00:00:00.000Z",
		...patch,
	};
	return { ...base, missing: patch.missing ?? missingItems(base, !!base.ownerUserId) };
}
