/**
 * @jest-environment node
 */
// The PostgreSQL classification, held to schema.prisma as Prisma itself reads
// it (the DMMF), so a model added to the schema without a decision about
// export, deletion and erasure fails here.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/collector/overrides", () => ({ resetCollectionLookupCache: jest.fn() }));

import { Prisma } from "@prisma/client";
import { POSTGRES_MODELS, classifyModel, type ModelClass } from "@/lib/offboarding/postgres-models";
import { organisationRecordSets } from "@/lib/offboarding/postgres-records";
import { personRecordSets } from "@/lib/offboarding/person-records";

const models = Prisma.dmmf.datamodel.models;
const byName = new Map(models.map((m) => [m.name, m]));
const classes = POSTGRES_MODELS as Record<string, ModelClass>;

/** Models deletion may leave in place, each for a reason given in the classification. */
// SHIELD: PlatformLicense and PlatformState are the deployment's licence
// (self-hosted), global like the job schedule.
const RETAINED = ["VerificationRequest", "AssessmentLead", "OrganisationTombstone", "LegalHold", "ScheduledJob", "Lease", "PlatformLicense", "PlatformLicenseAddOn", "PlatformLicenseRevocations", "PatchFeedVersion", "KnownCveAdvisory", "KnownCveSignal", "KnownCveImportRun", "PlatformState", "IssuedLicense", "LicenseRevocationList", "PortalCustomer", "PortalEntitlement", "PortalUser", "PortalLoginToken", "PortalSession", "PortalSsoConfig", "PortalSsoDomain", "PortalSsoRequest", "PortalSsoAssertion", "PortalDeployment", "PortalAccessRequest", "SupportTicket", "SupportMessage", "BillingWebhookEvent", "RetiredTenantDatabase", // SHIELD: usage reporting.
	"UsageReportSender", "PortalUsageKey", "PortalUsageReport", // SHIELD: operator console (the provider's own deployment).
	"OpsConsoleKey", "OpsCustomer", "OpsBatch", "OpsItem", "OpsOutbound", "OpsCustomerMonth", // SHIELD: gated demo.
	"DemoLead", "ToolkitLead", // SHIELD: trust center.
	"TrustComplianceStatus", "TrustPolicyState", "TrustAccessRequest", // SHIELD: code security — the OSV.dev cache.
	"VulnAdvisory", "VulnPackageQuery", // SHIELD: crawler handling — operators' published crawler IP ranges.
	"CrawlerRangeSet"];

describe("PostgreSQL model classification", () => {
	it("classifies every model in schema.prisma, and nothing that is not in it", () => {
		const unclassified = models.map((m) => m.name).filter((name) => !classifyModel(name));
		expect(unclassified).toEqual([]);
		const stale = Object.keys(classes).filter((name) => !byName.has(name));
		expect(stale).toEqual([]);
		expect(models.length).toBeGreaterThan(30);
	});

	it("gives a reason for every model left out of the export or kept by deletion", () => {
		for (const [name, cls] of Object.entries(classes)) {
			if (!cls.export.include) expect([name, cls.export.reason.length > 10]).toEqual([name, true]);
			if (cls.deletion.kind === "retained") expect([name, cls.deletion.reason.length > 10]).toEqual([name, true]);
		}
	});

	it("keeps only the known global and evidentiary models when an organization is deleted", () => {
		const retained = Object.entries(classes)
			.filter(([, cls]) => cls.deletion.kind === "retained")
			.map(([name]) => name)
			.sort();
		expect(retained).toEqual([...RETAINED].sort());
	});

	it("has every cascade claim backed by an onDelete: Cascade relation to a model that is itself removed", () => {
		const removed = (name: string, seen: string[] = []): boolean => {
			if (seen.includes(name)) return false;
			const deletion = classes[name].deletion;
			if (deletion.kind === "explicit") return true;
			if (deletion.kind === "retained") return false;
			return deletion.via.every((field) => {
				const target = byName.get(name)!.fields.find((f) => f.name === field)!.type;
				return removed(target, [...seen, name]);
			});
		};
		for (const [name, cls] of Object.entries(classes)) {
			if (cls.deletion.kind !== "cascade") continue;
			expect([name, cls.deletion.via.length > 0]).toEqual([name, true]);
			for (const field of cls.deletion.via) {
				const relation = byName.get(name)!.fields.find((f) => f.name === field);
				expect([name, field, relation?.kind]).toEqual([name, field, "object"]);
				// The foreign key is on this model, so deleting the target deletes this row.
				expect([name, field, (relation?.relationFromFields || []).length > 0]).toEqual([name, field, true]);
				expect([name, field, relation?.relationOnDelete]).toEqual([name, field, "Cascade"]);
			}
			expect([name, removed(name)]).toEqual([name, true]);
		}
	});

	it("has an organization record set for every included model, and a classification for every set", () => {
		const sets = organisationRecordSets("org1");
		const names = sets.map((s) => s.name);
		expect(new Set(names).size).toBe(names.length);
		for (const [name, cls] of Object.entries(classes)) {
			if (!cls.export.include) continue;
			const set = sets.find((s) => s.name === (cls.export as { set: string }).set);
			expect([name, set?.models.includes(name)]).toEqual([name, true]);
		}
		for (const set of sets) {
			for (const model of set.models) {
				const cls = classifyModel(model);
				expect([set.name, model, cls?.export]).toEqual([set.name, model, expect.objectContaining({ include: true, set: set.name })]);
			}
		}
	});

	it("never exports a model it excludes", () => {
		const exported = new Set(organisationRecordSets("org1").flatMap((s) => s.models));
		for (const [name, cls] of Object.entries(classes)) {
			if (!cls.export.include) expect([name, exported.has(name)]).toEqual([name, false]);
		}
	});

	it("has a person record set for every model holding person data that a person export includes", () => {
		const sets = personRecordSets("org1", { names: ["ana"], emails: [] });
		for (const [name, cls] of Object.entries(classes)) {
			const person = cls.person;
			if (!person.holds || !("set" in person.export)) continue;
			const wanted = person.export.set;
			const set = sets.find((s) => s.name === wanted);
			expect([name, set?.models.includes(name)]).toEqual([name, true]);
		}
		for (const set of sets) {
			for (const model of set.models) {
				const person = classifyModel(model)?.person;
				expect([model, person?.holds]).toEqual([model, true]);
			}
		}
	});

	it("marks the collection override as person data that erasure deletes or neutralises", () => {
		expect(POSTGRES_MODELS.CollectionOverride.export).toEqual(expect.objectContaining({ include: true, set: "collection_overrides", scope: "config" }));
		expect(POSTGRES_MODELS.CollectionOverride.person).toEqual(
			expect.objectContaining({ holds: true, export: { set: "collection_overrides" }, erasure: "deleted-or-neutralised" })
		);
	});
});
