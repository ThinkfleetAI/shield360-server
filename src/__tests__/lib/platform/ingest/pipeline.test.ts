/**
 * @jest-environment node
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		ingestPipelinePolicy: {
			findUnique: jest.fn(),
			upsert: jest.fn(),
		},
	},
}));

import prisma from "@/lib/prisma";
import {
	DEFAULT_INGEST_PIPELINE_POLICY,
	getIngestPipelinePolicy,
	getIngestPipelinePolicyCached,
	parseIngestPipelinePolicy,
	resetIngestPipelinePolicyCache,
	updateIngestPipelinePolicy,
} from "@/lib/platform/ingest/pipeline";
import { renderCollectorRemoteConfig } from "@/lib/platform/ingest/collector-config";

const mockPrisma = prisma as unknown as {
	ingestPipelinePolicy: { findUnique: jest.Mock; upsert: jest.Mock };
};

const valid = {
	mapVendorAttributes: true,
	redactSecrets: true,
	priceAtIngest: false,
	overwriteSdkCost: false,
	extraRedactionPatterns: [{ name: "employee-id", regex: "EMP-[0-9]{6}" }],
};

beforeEach(() => {
	jest.clearAllMocks();
	resetIngestPipelinePolicyCache();
});

describe("parseIngestPipelinePolicy", () => {
	it("accepts a valid policy and trims pattern fields", () => {
		const [err, policy] = parseIngestPipelinePolicy({
			...valid,
			extraRedactionPatterns: [{ name: " employee-id ", regex: " EMP-[0-9]{6} " }],
		});
		expect(err).toBeNull();
		expect(policy).toEqual(valid);
	});

	it("accepts a policy without patterns", () => {
		const [err, policy] = parseIngestPipelinePolicy({ ...valid, extraRedactionPatterns: undefined });
		expect(err).toBeNull();
		expect(policy?.extraRedactionPatterns).toEqual([]);
	});

	it("rejects anything that is not an object or has a non-boolean flag", () => {
		expect(parseIngestPipelinePolicy(null)[0]).toMatch(/object/);
		expect(parseIngestPipelinePolicy([])[0]).toMatch(/object/);
		expect(parseIngestPipelinePolicy({ ...valid, priceAtIngest: "yes" })[0]).toMatch(/priceAtIngest/);
	});

	it("rejects patterns RE2 would not compile, bad names and duplicates", () => {
		expect(parseIngestPipelinePolicy({ ...valid, extraRedactionPatterns: "x" })[0]).toMatch(/list/);
		expect(parseIngestPipelinePolicy({ ...valid, extraRedactionPatterns: [{ name: "", regex: "a" }] })[0]).toMatch(/name/);
		expect(parseIngestPipelinePolicy({ ...valid, extraRedactionPatterns: [{ name: "ok", regex: "(" }] })[0]).toMatch(/ok/);
		expect(
			parseIngestPipelinePolicy({ ...valid, extraRedactionPatterns: [{ name: "look", regex: "(?<=a)b" }] })[0]
		).toMatch(/look/);
		expect(
			parseIngestPipelinePolicy({
				...valid,
				extraRedactionPatterns: [
					{ name: "dup", regex: "a+" },
					{ name: "dup", regex: "b+" },
				],
			})[0]
		).toMatch(/twice/);
		const tooMany = Array.from({ length: 51 }, (_, i) => ({ name: `p${i}`, regex: "a+" }));
		expect(parseIngestPipelinePolicy({ ...valid, extraRedactionPatterns: tooMany })[0]).toMatch(/50/);
	});
});

describe("get / update", () => {
	it("returns the defaults when nothing was saved", async () => {
		mockPrisma.ingestPipelinePolicy.findUnique.mockResolvedValue(null);
		await expect(getIngestPipelinePolicy("cfg-1")).resolves.toEqual(DEFAULT_INGEST_PIPELINE_POLICY);
	});

	it("reads a saved row, dropping malformed pattern JSON rather than failing", async () => {
		mockPrisma.ingestPipelinePolicy.findUnique.mockResolvedValue({
			mapVendorAttributes: false,
			redactSecrets: true,
			priceAtIngest: true,
			overwriteSdkCost: true,
			extraRedactionPatterns: "not json",
		});
		await expect(getIngestPipelinePolicy("cfg-1")).resolves.toEqual({
			mapVendorAttributes: false,
			redactSecrets: true,
			priceAtIngest: true,
			overwriteSdkCost: true,
			extraRedactionPatterns: [],
		});
	});

	it("upserts by database config, serializing the patterns, and clears the cache", async () => {
		mockPrisma.ingestPipelinePolicy.findUnique.mockResolvedValue(null);
		await getIngestPipelinePolicyCached("cfg-1");
		await getIngestPipelinePolicyCached("cfg-1");
		expect(mockPrisma.ingestPipelinePolicy.findUnique).toHaveBeenCalledTimes(1);

		mockPrisma.ingestPipelinePolicy.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => create);
		const saved = await updateIngestPipelinePolicy("cfg-1", valid, "user-1");
		expect(mockPrisma.ingestPipelinePolicy.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { databaseConfigId: "cfg-1" },
				create: expect.objectContaining({
					databaseConfigId: "cfg-1",
					extraRedactionPatterns: JSON.stringify(valid.extraRedactionPatterns),
					updatedByUserId: "user-1",
				}),
			})
		);
		expect(saved).toEqual(valid);

		await getIngestPipelinePolicyCached("cfg-1");
		expect(mockPrisma.ingestPipelinePolicy.findUnique).toHaveBeenCalledTimes(2);
	});
});

describe("renderCollectorRemoteConfig", () => {
	it("renders only the processor section, with patterns as quoted scalars", () => {
		const yaml = renderCollectorRemoteConfig({
			...valid,
			extraRedactionPatterns: [{ name: "quote \"me\"", regex: "a\\d+\"b" }],
		});
		expect(yaml).toContain("processors:\n  shield360enrich:");
		expect(yaml).toContain("      enabled: false\n      overwrite: false");
		expect(yaml).toContain('        - name: "quote \\"me\\""');
		expect(yaml).toContain('          regex: "a\\\\d+\\"b"');
		expect(yaml).not.toMatch(/exporters|receivers|service:/);
	});

	it("renders an empty pattern list explicitly", () => {
		expect(renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY)).toContain("patterns: []");
	});

	// SHIELD: data retention — the processor's content stage.
	it("renders the data retention setting as the content section, storing nothing by default", () => {
		expect(renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY)).toContain(
			"    content:\n      store_prompts: false\n      store_tool_content: false\n      store_sensitive_values: false\n      store_free_text: false\n      store_actions: true\n      keep_personal_data: false\n"
		);
		const yaml = renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY, {
			storeContent: true,
			storeToolContent: false,
			storeSensitiveValues: true,
			storeFreeText: false,
			storeActions: false,
			maskPii: false,
		});
		expect(yaml).toContain("      store_prompts: true\n      store_tool_content: false\n      store_sensitive_values: true");
		expect(yaml).toContain("      keep_personal_data: true");
	});

	// SHIELD: the collector's e-mail token is keyed with the tenant's guard fingerprint key.
	it("renders the fingerprint key only when it is a hex key", () => {
		const key = "ab".repeat(32);
		expect(renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY, undefined, key)).toContain(`      keep_personal_data: false\n      keep_kinds: []\n      fingerprint_key: "${key}"\n`);
		expect(renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY)).not.toContain("fingerprint_key");
		expect(renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY, undefined, 'x"\nexporters: {}')).not.toContain("fingerprint_key");
	});

	// SHIELD: cost per end customer — the collector keeps customer ids by the organisation's rules.
	it("renders the customer id setting, failing closed when it is unknown", () => {
		const key = "cd".repeat(32);
		expect(renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY, undefined, undefined, { hashTenants: false, hashKey: key })).toContain(
			`    customer_identity:\n      known: true\n      hash_tenant_ids: false\n      hash_key: "${key}"\n`
		);
		expect(renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY, undefined, undefined, { hashTenants: true })).toContain("      known: true\n      hash_tenant_ids: true\n");
		const unknown = renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY, undefined, undefined, { hashTenants: false, unknown: true, hashKey: key });
		expect(unknown).toContain("      known: false\n");
		expect(unknown).not.toContain("hash_key");
		expect(renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY)).toContain("      known: false\n");
		expect(renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY, undefined, undefined, { hashTenants: false, hashKey: 'x"\nexporters: {}' })).not.toContain("hash_key");
	});
});
