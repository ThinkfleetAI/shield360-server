/**
 * @jest-environment node
 */
const mockPrisma = {
	databaseConfig: { findMany: jest.fn() },
	collectionOverride: { findMany: jest.fn(), deleteMany: jest.fn(), updateMany: jest.fn(), upsert: jest.fn() },
	// SHIELD: policy targeting — person targets.
	enforcementTarget: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({ count: 0 })) },
	subscriptionSeat: { findMany: jest.fn(), deleteMany: jest.fn() },
	collectorDevice: { findMany: jest.fn(), updateMany: jest.fn() },
	// SHIELD: AI account identity.
	aiAccountIdentity: { findMany: jest.fn(async (_args?: any): Promise<unknown[]> => []), deleteMany: jest.fn(async (_args?: any) => ({ count: 0 })) },
	aiPlanUsageReading: { findMany: jest.fn(async (_args?: any): Promise<unknown[]> => []), deleteMany: jest.fn(async (_args?: any) => ({ count: 0 })) },
	aiInventoryRecord: { findMany: jest.fn(), update: jest.fn() },
	aiRisk: { findMany: jest.fn(), update: jest.fn() },
	analystFinding: { findMany: jest.fn(), update: jest.fn() },
	controlApplicability: { findMany: jest.fn(), update: jest.fn() },
	complianceFinding: { findMany: jest.fn(), update: jest.fn() },
	// SHIELD: internal audits and management reviews.
	internalAudit: { findMany: jest.fn(async () => []), update: jest.fn() },
	internalAuditConclusion: { findMany: jest.fn(async () => []), update: jest.fn() },
	managementReview: { findMany: jest.fn(async () => []), update: jest.fn() },
	managementReviewAction: { findMany: jest.fn(async () => []), update: jest.fn() },
	// SHIELD: AI intake.
	aiIntakeRequest: { findMany: jest.fn(async () => []), update: jest.fn() },
	user: { findMany: jest.fn(async () => []) },
	// SHIELD: impact assessments.
	impactAssessment: { findMany: jest.fn(async () => []), update: jest.fn() },
	budget: { deleteMany: jest.fn() },
	budgetOverride: { deleteMany: jest.fn() },
	vendorSpendLimit: { deleteMany: jest.fn() },
	// SHIELD: security cases and review items.
	securityCase: { findMany: jest.fn(async () => []), update: jest.fn(), updateMany: jest.fn(async () => ({ count: 0 })) },
	securityCaseEvent: { findMany: jest.fn(async () => []), update: jest.fn() },
	analystCaseInvestigation: { findMany: jest.fn(async () => []), update: jest.fn() },
	reviewItem: { findMany: jest.fn(async () => []), updateMany: jest.fn(async () => ({ count: 0 })) },
	// SHIELD: EU AI Act — serious incidents and literacy records.
	aiSeriousIncident: { findMany: jest.fn(async () => []), update: jest.fn() },
	// SHIELD: dataset registry.
	aiDataset: { findMany: jest.fn(async () => []), update: jest.fn() },
	aiLiteracyRecord: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({ count: 0 })) },
	// SHIELD: NAIC AIS Program — imported training completions.
	aisTrainingCompletion: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({ count: 0 })) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const resetCollectionLookupCache = jest.fn();
jest.mock("@/lib/platform/collector/overrides", () => ({
	resetCollectionLookupCache: (...a: unknown[]) => resetCollectionLookupCache(...a),
}));

import { erasePersonRecords, personKeys, personRecordSets, STOPPED_LEVELS } from "@/lib/offboarding/person-records";

const IDENTITY = { names: ["ana"], emails: ["ana@acme.test"] };
const OVERRIDE = {
	databaseConfigId: "cfgA",
	personKey: "ana",
	personName: "Ana Lima",
	browsingLevel: "off",
	networkLevel: null,
	contentCapture: "metadata_only",
};

beforeEach(() => {
	jest.clearAllMocks();
	mockPrisma.databaseConfig.findMany.mockResolvedValue([{ id: "cfgA" }, { id: "cfgB" }]);
	mockPrisma.collectionOverride.findMany.mockResolvedValue([OVERRIDE]);
	mockPrisma.collectionOverride.deleteMany.mockResolvedValue({ count: 1 });
	mockPrisma.collectionOverride.updateMany.mockResolvedValue({ count: 1 });
	mockPrisma.collectionOverride.upsert.mockResolvedValue({});
	mockPrisma.subscriptionSeat.findMany.mockResolvedValue([{ userName: "ana" }]);
	mockPrisma.subscriptionSeat.deleteMany.mockResolvedValue({ count: 2 });
	mockPrisma.collectorDevice.findMany.mockResolvedValue([{ id: "d1", username: "ana" }]);
	mockPrisma.collectorDevice.updateMany.mockResolvedValue({ count: 1 });
	mockPrisma.aiInventoryRecord.findMany.mockResolvedValue([]);
	mockPrisma.aiInventoryRecord.update.mockResolvedValue({});
	mockPrisma.budget.deleteMany.mockResolvedValue({ count: 1 });
	mockPrisma.budgetOverride.deleteMany.mockResolvedValue({ count: 2 });
	mockPrisma.vendorSpendLimit.deleteMany.mockResolvedValue({ count: 1 });
	mockPrisma.aiRisk.findMany.mockResolvedValue([]);
	mockPrisma.aiRisk.update.mockResolvedValue({});
	mockPrisma.analystFinding.findMany.mockResolvedValue([]);
	mockPrisma.analystFinding.update.mockResolvedValue({});
	mockPrisma.controlApplicability.findMany.mockResolvedValue([]);
	mockPrisma.controlApplicability.update.mockResolvedValue({});
	mockPrisma.complianceFinding.findMany.mockResolvedValue([]);
	mockPrisma.complianceFinding.update.mockResolvedValue({});
	mockPrisma.impactAssessment.findMany.mockResolvedValue([]);
	mockPrisma.impactAssessment.update.mockResolvedValue({} as never);
});

// SHIELD: AI inventory entries name people only in free text.
const INVENTORY_ENTRY = {
	databaseConfigId: "cfgA",
	assetKey: "tool:cursor",
	owner: "Ana Lima",
	riskRating: "medium",
	riskRationale: "Approved by the platform team",
	notes: "Ask ana@acme.test before renewing",
	reviewedAt: null,
	statusOverride: null,
	updatedAt: new Date("2026-09-01T00:00:00Z"),
};

async function collect(set: { rows: () => AsyncIterable<Record<string, unknown>> }) {
	const out: Record<string, unknown>[] = [];
	for await (const row of set.rows()) out.push(row);
	return out;
}

describe("personKeys", () => {
	it("matches overrides by every identity, as the collector keys them", () => {
		expect(personKeys({ names: ["ACME\\Ana"], emails: ["Ana@Acme.test"] })).toEqual(["ana", "ana@acme.test"]);
	});
});

describe("personRecordSets", () => {
	it("exports the person's collection override, only from the organization's configs", async () => {
		const sets = personRecordSets("org1", IDENTITY);
		const overrides = sets.find((s) => s.name === "collection_overrides")!;
		expect(await collect(overrides)).toEqual([OVERRIDE]);
		expect(mockPrisma.databaseConfig.findMany).toHaveBeenCalledWith({ where: { project: { organisationId: "org1" } }, select: { id: true } });
		const args = mockPrisma.collectionOverride.findMany.mock.calls[0][0];
		expect(args.where).toEqual({ databaseConfigId: { in: ["cfgA", "cfgB"] }, personKey: { in: ["ana", "ana@acme.test"] } });
		expect(args.select.id).toBeUndefined();
	});

	it("exports seats and machines by the person's names, without the device token", async () => {
		const sets = personRecordSets("org1", IDENTITY);
		expect(await collect(sets.find((s) => s.name === "subscription_seats")!)).toEqual([{ userName: "ana" }]);
		expect(mockPrisma.subscriptionSeat.findMany.mock.calls[0][0].where).toEqual({
			subscription: { databaseConfigId: { in: ["cfgA", "cfgB"] } },
			userName: { in: ["ana", "ana@acme.test"], mode: "insensitive" },
		});
		expect(await collect(sets.find((s) => s.name === "collector_devices")!)).toEqual([{ id: "d1", username: "ana" }]);
		expect(mockPrisma.collectorDevice.findMany.mock.calls[0][0].select.tokenHash).toBeUndefined();
	});

	it("exports the AI inventory entries whose owners, purpose, use case, rationale, notes or conditions name the person, from the organization's configs", async () => {
		mockPrisma.aiInventoryRecord.findMany.mockResolvedValue([INVENTORY_ENTRY]);
		const sets = personRecordSets("org1", IDENTITY);
		expect(await collect(sets.find((s) => s.name === "ai_inventory_records")!)).toEqual([INVENTORY_ENTRY]);
		const args = mockPrisma.aiInventoryRecord.findMany.mock.calls[0][0];
		expect(args.where.databaseConfigId).toEqual({ in: ["cfgA", "cfgB"] });
		expect(args.where.OR).toEqual(
			expect.arrayContaining([
				{ owner: { contains: "ana", mode: "insensitive" } },
				{ businessOwner: { contains: "ana", mode: "insensitive" } },
				{ purpose: { contains: "ana", mode: "insensitive" } },
				{ useCase: { contains: "ana", mode: "insensitive" } },
				{ notes: { contains: "ana@acme.test", mode: "insensitive" } },
				{ riskRationale: { contains: "ana", mode: "insensitive" } },
				{ conditions: { contains: "ana@acme.test", mode: "insensitive" } },
			])
		);
	});

	it("reads nothing for an identity with no names", async () => {
		const sets = personRecordSets("org1", { names: [], emails: [] });
		for (const set of sets) expect(await collect(set)).toEqual([]);
		expect(mockPrisma.databaseConfig.findMany).not.toHaveBeenCalled();
	});
});

describe("erasePersonRecords", () => {
	it("deletes the collection override by default, so the person follows the organization again", async () => {
		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(mockPrisma.collectionOverride.deleteMany).toHaveBeenCalledWith({
			where: { databaseConfigId: { in: ["cfgA", "cfgB"] }, personKey: { in: ["ana", "ana@acme.test"] } },
		});
		expect(mockPrisma.collectionOverride.upsert).not.toHaveBeenCalled();
		expect(mockPrisma.collectionOverride.updateMany).not.toHaveBeenCalled();
		expect(result.collectionOverride).toEqual({ action: "deleted", rows: 1 });
		expect(resetCollectionLookupCache).toHaveBeenCalledWith("cfgA");
		expect(resetCollectionLookupCache).toHaveBeenCalledWith("cfgB");
	});

	it("with stopCollecting, keeps an override at the lowest levels under a neutral name, keyed as before", async () => {
		const result = await erasePersonRecords("org1", "ACME\\Ana", IDENTITY, { stopCollecting: true, userId: "admin1" });
		expect(mockPrisma.collectionOverride.deleteMany).not.toHaveBeenCalled();
		const neutral = { personName: "Erased person", browsingLevel: "off", networkLevel: "off", contentCapture: "minimal", aiSoftwareLevel: "off", updatedByUserId: "admin1" };
		expect(mockPrisma.collectionOverride.updateMany).toHaveBeenCalledWith({
			where: { databaseConfigId: { in: ["cfgA", "cfgB"] }, personKey: { in: ["ana", "ana@acme.test"] } },
			data: neutral,
		});
		// One in every config of the organisation, so nothing they report is collected above the minimum.
		expect(mockPrisma.collectionOverride.upsert).toHaveBeenCalledTimes(2);
		expect(mockPrisma.collectionOverride.upsert).toHaveBeenCalledWith({
			where: { databaseConfigId_personKey: { databaseConfigId: "cfgB", personKey: "ana" } },
			create: { databaseConfigId: "cfgB", personKey: "ana", ...neutral },
			update: neutral,
		});
		// The real name never survives; the key does, so enforcement still matches.
		expect(JSON.stringify(mockPrisma.collectionOverride.upsert.mock.calls)).not.toContain("Ana Lima");
		expect(result.collectionOverride).toEqual({ action: "neutralised", rows: 1, configs: 2 });
		expect(STOPPED_LEVELS).toEqual({ browsingLevel: "off", networkLevel: "off", contentCapture: "minimal", aiSoftwareLevel: "off" });
	});

	it("removes the person's seats and forgets the account a machine was enrolled from", async () => {
		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(mockPrisma.subscriptionSeat.deleteMany).toHaveBeenCalledWith({
			where: { subscription: { databaseConfigId: { in: ["cfgA", "cfgB"] } }, userName: { in: ["ana", "ana@acme.test"], mode: "insensitive" } },
		});
		expect(mockPrisma.collectorDevice.updateMany).toHaveBeenCalledWith({
			where: { databaseConfigId: { in: ["cfgA", "cfgB"] }, username: { in: ["ana", "ana@acme.test"], mode: "insensitive" } },
			data: { username: "" },
		});
		expect(result).toEqual(expect.objectContaining({ subscriptionSeats: 2, collectorDevices: 1 }));
	});

	// SHIELD: AI account identity.
	it("exports the person's AI account readings masked, never the full identifier, and erasure deletes them", async () => {
		mockPrisma.aiAccountIdentity.findMany.mockResolvedValue([{ id: "r1", userName: "ana", identifierMasked: "a\u2022\u2022\u2022@personal-mail.example" }]);
		const sets = personRecordSets("org1", IDENTITY);
		expect(await collect(sets.find((s) => s.name === "ai_account_identities")!)).toHaveLength(1);
		const args = mockPrisma.aiAccountIdentity.findMany.mock.calls[0][0];
		expect(args.where).toEqual({ databaseConfigId: { in: ["cfgA", "cfgB"] }, userName: { in: ["ana", "ana@acme.test"], mode: "insensitive" } });
		expect(args.select.identifierFull).toBeUndefined();
		expect(args.select.identifierMasked).toBe(true);

		mockPrisma.aiAccountIdentity.deleteMany.mockResolvedValue({ count: 3 });
		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(mockPrisma.aiAccountIdentity.deleteMany).toHaveBeenCalledWith({
			where: { databaseConfigId: { in: ["cfgA", "cfgB"] }, userName: { in: ["ana", "ana@acme.test"], mode: "insensitive" } },
		});
		expect(result.aiAccountIdentities).toBe(3);
	});

	it("clears the AI inventory text that names the person and keeps the entry and its rating", async () => {
		mockPrisma.aiInventoryRecord.findMany.mockResolvedValue([
			INVENTORY_ENTRY,
			// Found by substring, but "management" does not name "ana".
			{ ...INVENTORY_ENTRY, assetKey: "tool:codex", owner: "Security team", riskRationale: "Signed off by management", notes: "" },
		]);
		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(mockPrisma.aiInventoryRecord.findMany.mock.calls[0][0].where.databaseConfigId).toEqual({ in: ["cfgA", "cfgB"] });
		// "Ana Lima" and the email name her; the platform team's rationale does not.
		expect(mockPrisma.aiInventoryRecord.update).toHaveBeenCalledTimes(1);
		expect(mockPrisma.aiInventoryRecord.update).toHaveBeenCalledWith({
			where: { databaseConfigId_assetKey: { databaseConfigId: "cfgA", assetKey: "tool:cursor" } },
			data: { owner: "", notes: "" },
		});
		expect(result.aiInventoryRecords).toBe(1);
	});

	it("exports and clears AI risks whose free text names the person, keeping the risk", async () => {
		const RISK = { id: "risk00000001", databaseConfigId: "cfgA", title: "Ana's laptop sends code to AI", description: "", treatmentPlan: "Ask Ana", owner: "Security", acceptanceRationale: "" };
		mockPrisma.aiRisk.findMany.mockResolvedValue([RISK, { ...RISK, id: "risk00000002", title: "Key management", treatmentPlan: "banana" }]);
		const sets = personRecordSets("org1", IDENTITY);
		expect(await collect(sets.find((s) => s.name === "ai_risks")!)).toEqual([RISK]);
		expect(mockPrisma.aiRisk.findMany.mock.calls[0][0].where.databaseConfigId).toEqual({ in: ["cfgA", "cfgB"] });

		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(mockPrisma.aiRisk.update).toHaveBeenCalledTimes(1);
		const [{ where, data }] = mockPrisma.aiRisk.update.mock.calls[0];
		expect(where).toEqual({ id: "risk00000001" });
		expect(data).toEqual({ title: expect.not.stringMatching(/ana/i), treatmentPlan: "" });
		expect(result.aiRisks).toBe(1);
	});

	// SHIELD: Statement of Applicability.
	it("exports and clears Statement of Applicability text that names the person, keeping the entry and a justification", async () => {
		const ENTRY = {
			id: "soa00000001",
			databaseConfigId: "cfgA",
			framework: "iso_42001",
			controlId: "A.5.5",
			applicability: "not_applicable",
			justification: "Ana Lima confirmed no public-facing AI",
			owner: "Ana Lima",
			evidenceRef: "https://wiki.example.com/soa",
			reviewedBy: "Security",
		};
		mockPrisma.controlApplicability.findMany.mockResolvedValue([ENTRY, { ...ENTRY, id: "soa00000002", controlId: "A.7.4", justification: "", owner: "Data team" }]);
		const sets = personRecordSets("org1", IDENTITY);
		expect(await collect(sets.find((s) => s.name === "control_applicability")!)).toEqual([ENTRY]);
		expect(mockPrisma.controlApplicability.findMany.mock.calls[0][0].where.databaseConfigId).toEqual({ in: ["cfgA", "cfgB"] });

		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(mockPrisma.controlApplicability.update).toHaveBeenCalledTimes(1);
		const [{ where, data }] = mockPrisma.controlApplicability.update.mock.calls[0];
		expect(where).toEqual({ id: "soa00000001" });
		expect(data).toEqual({ justification: expect.not.stringMatching(/ana/i), owner: "" });
		expect(data.justification).not.toBe("");
		expect(result.controlApplicability).toBe(1);
	});

	// SHIELD: findings and corrective actions.
	it("exports and clears finding text that names the person, keeping the finding and its steps", async () => {
		const FINDING = {
			id: "cfinding000000000000001",
			databaseConfigId: "cfgA",
			status: "action_planned",
			title: "A.6.2.7 not met",
			description: "",
			owner: "Ana Lima",
			containment: "Paused the agent",
			rootCause: "ana@acme.test approved without review",
			actionPlan: "Add a second approver",
			effectivenessReason: "",
			acceptanceJustification: "",
			acceptanceApprover: "",
		};
		mockPrisma.complianceFinding.findMany.mockResolvedValue([FINDING, { ...FINDING, id: "cfinding000000000000002", owner: "Platform team", rootCause: "No review step" }]);
		const sets = personRecordSets("org1", IDENTITY);
		expect(await collect(sets.find((s) => s.name === "compliance_findings")!)).toEqual([FINDING]);
		expect(mockPrisma.complianceFinding.findMany.mock.calls[0][0].where.databaseConfigId).toEqual({ in: ["cfgA", "cfgB"] });

		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(mockPrisma.complianceFinding.update).toHaveBeenCalledTimes(1);
		const [{ where, data }] = mockPrisma.complianceFinding.update.mock.calls[0];
		expect(where).toEqual({ id: "cfinding000000000000001" });
		expect(data).toEqual({ owner: "", rootCause: "" });
		expect(result.complianceFindings).toBe(1);
	});

	// SHIELD: AI intake.
	it("exports the AI requests the person made or whose text names them, and clears only that text", async () => {
		const blank = { assetType: "tool", assetKey: "tool:cursor", name: "Cursor", vendor: "", status: "approved", purpose: "", useCase: "", users: "", justification: "", infoQuestion: "", infoAnswer: "", owner: "", conditions: "", rejectionReason: "" };
		const NAMED = { ...blank, id: "cintake000000000000000001", databaseConfigId: "cfgA", requesterUserId: "user_x", users: "Ana and the web team", owner: "Platform team" };
		const MADE = { ...blank, id: "cintake000000000000000002", databaseConfigId: "cfgB", requesterUserId: "user_ana", purpose: "Code review" };
		const OTHER = { ...blank, id: "cintake000000000000000003", databaseConfigId: "cfgA", requesterUserId: "user_x", purpose: "Management reports" };
		mockPrisma.aiIntakeRequest.findMany.mockResolvedValue([NAMED, MADE, OTHER] as never);
		mockPrisma.user.findMany.mockResolvedValue([{ id: "user_ana" }] as never);
		const sets = personRecordSets("org1", IDENTITY);
		expect(await collect(sets.find((s) => s.name === "ai_intake_requests")!)).toEqual([NAMED, MADE]);
		expect((mockPrisma.aiIntakeRequest.findMany.mock.calls[0] as unknown as [{ where: unknown }])[0].where).toEqual({ databaseConfigId: { in: ["cfgA", "cfgB"] } });

		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(mockPrisma.aiIntakeRequest.update).toHaveBeenCalledTimes(1);
		expect(mockPrisma.aiIntakeRequest.update).toHaveBeenCalledWith({ where: { id: "cintake000000000000000001" }, data: { users: "" } });
		expect(result.aiIntakeRequests).toBe(1);
	});

	it("exports and clears impact assessment text that names the person, harm notes included, keeping the assessment and its choices", async () => {
		const NAMING = {
			id: "cimpact00000000000000001",
			databaseConfigId: "cfgA",
			assetKey: "otel:support",
			version: 2,
			status: "approved",
			purpose: "Answers customer tickets",
			context: "Ana Lima reviews the replies",
			affectedNotes: "",
			mitigationNotes: "",
			residualNotes: "",
			oversightNotes: "ana@acme.test signs off weekly",
			societalNotes: "",
			decisionNotes: "",
			harms: [
				{ category: "privacy", likelihood: 3, severity: 4, residual: "medium", notes: "Ask Ana" },
				{ category: "misinformation", likelihood: 2, severity: 2, residual: "low", notes: "Replies are checked" },
			],
		};
		const UNRELATED = { ...NAMING, id: "cimpact00000000000000002", context: "Management team reviews", oversightNotes: "", harms: [{ category: "privacy", likelihood: 1, severity: 1, residual: "low", notes: "Banana" }] };
		mockPrisma.impactAssessment.findMany.mockResolvedValue([NAMING, UNRELATED] as never);
		const sets = personRecordSets("org1", IDENTITY);
		expect((await collect(sets.find((s) => s.name === "impact_assessments")!)).map((r: any) => r.id)).toEqual([NAMING.id]);
		expect((mockPrisma.impactAssessment.findMany.mock.calls[0] as any)[0].where.databaseConfigId).toEqual({ in: ["cfgA", "cfgB"] });

		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(mockPrisma.impactAssessment.update).toHaveBeenCalledTimes(1);
		const [{ where, data }] = mockPrisma.impactAssessment.update.mock.calls[0] as any[];
		expect(where).toEqual({ id: NAMING.id });
		expect(data.context).toBe("");
		expect(data.oversightNotes).toBe("");
		expect(data.purpose).toBeUndefined();
		expect(data.harms).toEqual([
			{ category: "privacy", likelihood: 3, severity: 4, residual: "medium", notes: "" },
			{ category: "misinformation", likelihood: 2, severity: 2, residual: "low", notes: "Replies are checked" },
		]);
		expect(result.impactAssessments).toBe(1);
	});

	it("exports AI analyst findings that name the person or alias them, and erases them from the finding", async () => {
		const ALIASED = {
			id: "find00000001",
			databaseConfigId: "cfgA",
			kind: "investigation",
			title: "Investigation: person-1 pasted data",
			summary: "person-1 sent 4 blocked requests.",
			severity: "warning",
			subjects: [{ alias: "person-1", type: "person", key: "ana@acme.test" }, { alias: "machine-1", type: "machine", key: "build-01" }],
			evidence: { links: [], counts: [], timeRange: null, subjects: ["person-1", "machine-1"] },
			feedbackNote: "",
			createdAt: new Date("2026-10-01T00:00:00Z"),
		};
		const NAMED = { ...ALIASED, id: "find00000002", subjects: [], title: "Ana pasted data", summary: "Ask Ana about it.", feedbackNote: "Ana said it was a test" };
		const UNRELATED = { ...ALIASED, id: "find00000003", subjects: [], title: "Banana budget", summary: "Spend rose." };
		mockPrisma.analystFinding.findMany.mockResolvedValue([ALIASED, NAMED, UNRELATED]);

		const sets = personRecordSets("org1", IDENTITY);
		const exported = await collect(sets.find((s) => s.name === "analyst_findings")!);
		expect(exported.map((r: any) => r.id)).toEqual(["find00000001", "find00000002"]);
		expect(mockPrisma.analystFinding.findMany.mock.calls[0][0].where.databaseConfigId).toEqual({ in: ["cfgA", "cfgB"] });

		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(result.analystFindings).toBe(2);
		const updates = mockPrisma.analystFinding.update.mock.calls.map(([arg]: any[]) => arg);
		const aliased = updates.find((u: any) => u.where.id === "find00000001").data;
		expect(aliased.subjects).toEqual([{ alias: "machine-1", type: "machine", key: "build-01" }]);
		expect(aliased.summary).toBe("person-1 sent 4 blocked requests.");
		const named = updates.find((u: any) => u.where.id === "find00000002").data;
		for (const field of ["title", "summary", "feedbackNote"]) expect(named[field]).not.toMatch(/\bana\b/i);
		expect(updates.find((u: any) => u.where.id === "find00000003")).toBeUndefined();
	});

	it("deletes per-person budgets on the person, only in this organization", async () => {
		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(mockPrisma.budget.deleteMany).toHaveBeenCalledWith({
			where: { organisationId: "org1", scopeType: "person", scopeValue: { in: ["ana", "ana@acme.test"], mode: "insensitive" } },
		});
		expect(result.budgets).toBe(1);
	});

	it("deletes the person's mirrored vendor spend limits, only in this organization", async () => {
		const result = await erasePersonRecords("org1", "ana", IDENTITY);
		expect(mockPrisma.vendorSpendLimit.deleteMany).toHaveBeenCalledWith({
			where: { organisationId: "org1", scopeType: "user", subject: { in: ["ana", "ana@acme.test"], mode: "insensitive" } },
		});
		expect(result.vendorSpendLimits).toBe(1);
	});
});
