/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayJson: jest.fn() }));
jest.mock("google-auth-library", () => ({ JWT: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn(),
}));

import { gatewayJson } from "@/lib/platform/agent-gateway/http";
import { dataCollector } from "@/lib/platform/common";
import { awsTagValue, azureTagValue, syncAwsCosts, syncAzureCosts } from "@/lib/platform/spend/sources/cloud";
import { BIGQUERY_WAIT_MS, MAX_POLLS, billingExportQuery, parseServiceAccount, syncGcpBilling } from "@/lib/platform/spend/sources/gcp";
import { cloudSpend, isAiService } from "@/lib/platform/spend/cloud-read";
import { AI_SOURCES, CLOUD_SOURCES } from "@/lib/platform/spend/types";

const json = gatewayJson as jest.Mock;
const read = dataCollector as jest.Mock;
const net = { allowHttp: false, allowPrivateNetwork: false };
const window = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-09-03T00:00:00Z") };

beforeEach(() => {
	json.mockReset();
	read.mockReset();
});

describe("the two predicates", () => {
	it("name the same cloud types from both sides", () => {
		expect(AI_SOURCES).toBe("source NOT IN ('aws_costs', 'azure_costs', 'gcp_costs')");
		expect(CLOUD_SOURCES).toBe("source IN ('aws_costs', 'azure_costs', 'gcp_costs')");
	});
});

describe("AWS, every service", () => {
	it("groups by service and the cost allocation tag, keeps every service, and reads the tag value", async () => {
		json.mockResolvedValueOnce({
			ResultsByTime: [
				{
					TimePeriod: { Start: "2026-09-01" },
					Groups: [
						{ Keys: ["Amazon Relational Database Service", "Project$payments"], Metrics: { UnblendedCost: { Amount: "120.5", Unit: "USD" } } },
						{ Keys: ["Amazon Bedrock", "Project$"], Metrics: { UnblendedCost: { Amount: "8", Unit: "USD" } } },
						{ Keys: ["AWS Lambda", "Project$payments"], Metrics: { UnblendedCost: { Amount: "0", Unit: "USD" } } },
					],
				},
			],
		});
		const { costs } = await syncAwsCosts({ accessKeyId: "AKID", secretAccessKey: "s" }, window, { tagKey: "Project", ...net });
		const body = JSON.parse(json.mock.calls[0][1].body);
		expect(body.GroupBy).toEqual([
			{ Type: "DIMENSION", Key: "SERVICE" },
			{ Type: "TAG", Key: "Project" },
		]);
		expect(costs).toEqual([
			expect.objectContaining({ day: "2026-09-01", product: "AWS", project: "payments", item: "Amazon Relational Database Service", amount: 120.5 }),
			expect.objectContaining({ product: "AWS", project: "(untagged)", item: "Amazon Bedrock", amount: 8 }),
		]);
	});

	it("groups by account when no tag is given", async () => {
		json.mockResolvedValueOnce({ ResultsByTime: [{ TimePeriod: { Start: "2026-09-01" }, Groups: [{ Keys: ["Amazon S3", "123456789012"], Metrics: { UnblendedCost: { Amount: "3", Unit: "USD" } } }] }] });
		const { costs } = await syncAwsCosts({ accessKeyId: "AKID", secretAccessKey: "s" }, window, net);
		expect(JSON.parse(json.mock.calls[0][1].body).GroupBy[1]).toEqual({ Type: "DIMENSION", Key: "LINKED_ACCOUNT" });
		expect(costs[0]).toMatchObject({ project: "123456789012", item: "Amazon S3" });
		expect(awsTagValue("Team$")).toBe("(untagged)");
		expect(awsTagValue("Team$core")).toBe("core");
	});
});

describe("Azure, every service", () => {
	it("groups by service and tag, without the AI filter, and reads the tag value", async () => {
		json
			.mockResolvedValueOnce({ access_token: "t" })
			.mockResolvedValueOnce({
				properties: {
					columns: [{ name: "Cost" }, { name: "UsageDate" }, { name: "ServiceName" }, { name: "Tag" }, { name: "Currency" }],
					rows: [
						[42, 20260901, "Virtual Machines", '"project":"payments"', "USD"],
						[5, 20260901, "Azure OpenAI", "", "USD"],
					],
					nextLink: null,
				},
			})
			.mockResolvedValueOnce({ properties: { columns: [{ name: "Cost" }], rows: [], nextLink: null } });
		const { costs } = await syncAzureCosts({ tenantId: "t", clientId: "c", clientSecret: "s" }, ["11111111-2222-3333-4444-555555555555"], window, { tagKey: "project", ...net });
		const body = JSON.parse(json.mock.calls[1][1].body);
		expect(body.dataset.grouping).toEqual([
			{ type: "Dimension", name: "ServiceName" },
			{ type: "TagKey", name: "project" },
		]);
		expect(body.dataset.filter).toBeUndefined();
		expect(costs).toEqual([
			expect.objectContaining({ day: "2026-09-01", product: "Azure", project: "payments", item: "Virtual Machines", amount: 42 }),
			expect.objectContaining({ product: "Azure", project: "(untagged)", item: "Azure OpenAI", amount: 5 }),
		]);
		expect(azureTagValue("project:core")).toBe("core");
	});
});

describe("Google Cloud, billing export", () => {
	const key = JSON.stringify({ client_email: "reader@acme.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\\nx\\n-----END PRIVATE KEY-----\\n", project_id: "acme" });

	it("reads the key file and builds a parameterised query over the export table", () => {
		expect(parseServiceAccount(key)).toMatchObject({ email: "reader@acme.iam.gserviceaccount.com", projectId: "acme" });
		expect(() => parseServiceAccount("{}")).toThrow(/client_email/);
		const sql = billingExportQuery("acme-prod.billing.gcp_billing_export_v1_X", "team");
		expect(sql).toContain("FROM `acme-prod.billing.gcp_billing_export_v1_X`");
		expect(sql).toContain("l.key = @label");
		expect(sql).toContain("DATE(usage_start_time) >= @start");
		expect(billingExportQuery("acme-prod.billing.t", "")).toContain("NULL AS label");
	});

	it("runs the query with a token for the service account, follows pages, and applies credits", async () => {
		json
			.mockResolvedValueOnce({
				jobReference: { jobId: "job1", location: "US" },
				pageToken: "p2",
				rows: [{ f: [{ v: "2026-09-01" }, { v: "Vertex AI" }, { v: "acme-prod" }, { v: "ml" }, { v: "12.5" }, { v: "USD" }] }],
			})
			.mockResolvedValueOnce({ rows: [{ f: [{ v: "2026-09-02" }, { v: "Compute Engine" }, { v: "acme-prod" }, { v: null }, { v: "0" }, { v: "USD" }] }, { f: [{ v: "2026-09-02" }, { v: "Cloud Storage" }, { v: "acme-prod" }, { v: null }, { v: "3" }, { v: "USD" }] }] });
		const tokenFor = jest.fn(async () => "tok");
		const { costs } = await syncGcpBilling(key, window, { billingTable: "acme-prod.billing.gcp_billing_export_v1_X", labelKey: "team", tokenFor, ...net });
		expect(tokenFor).toHaveBeenCalledWith(expect.objectContaining({ email: "reader@acme.iam.gserviceaccount.com" }));
		const [url, init] = json.mock.calls[0];
		expect(url).toBe("https://bigquery.googleapis.com/bigquery/v2/projects/acme-prod/queries");
		expect(init.headers.Authorization).toBe("Bearer tok");
		const body = JSON.parse(init.body);
		expect(body.queryParameters.map((p: { name: string }) => p.name)).toEqual(["start", "end", "label"]);
		expect(json.mock.calls[1][0]).toContain("/queries/job1?pageToken=p2");
		expect(costs).toEqual([
			expect.objectContaining({ day: "2026-09-01", product: "Google Cloud", project: "ml", item: "Vertex AI", amount: 12.5 }),
			expect.objectContaining({ day: "2026-09-02", project: "(unlabelled)", item: "Cloud Storage", amount: 3 }),
		]);
	});

	const row = (day: string, amount: string) => ({ f: [{ v: day }, { v: "Vertex AI" }, { v: "acme-prod" }, { v: null }, { v: amount }, { v: "USD" }] });
	const opts = { billingTable: "acme-prod.billing.gcp_billing_export_v1_X", tokenFor: async () => "tok", ...net };

	it("gives the HTTP request longer than BigQuery's own 60 s wait", async () => {
		json.mockResolvedValueOnce({ jobComplete: true, jobReference: { jobId: "j" }, rows: [row("2026-09-01", "1")] });
		await syncGcpBilling(key, window, opts);
		const [, init, , options] = json.mock.calls[0];
		expect(JSON.parse(init.body).timeoutMs).toBe(BIGQUERY_WAIT_MS);
		expect(options.timeoutMs).toBeGreaterThan(BIGQUERY_WAIT_MS);
	});

	it("polls jobs.getQueryResults until an unfinished query completes", async () => {
		json
			.mockResolvedValueOnce({ jobComplete: false, jobReference: { jobId: "slow", location: "EU" } })
			.mockResolvedValueOnce({ jobComplete: false, jobReference: { jobId: "slow", location: "EU" } })
			.mockResolvedValueOnce({ jobComplete: true, jobReference: { jobId: "slow", location: "EU" }, rows: [row("2026-09-01", "7.5")] });
		const { costs } = await syncGcpBilling(key, window, opts);
		expect(costs.map((c) => c.amount)).toEqual([7.5]);
		expect(json).toHaveBeenCalledTimes(3);
		expect(json.mock.calls[1][0]).toContain("/queries/slow?");
		expect(json.mock.calls[1][0]).toContain("location=EU");
		expect(json.mock.calls[1][0]).toContain("timeoutMs=");
		expect(json.mock.calls[1][3].timeoutMs).toBeGreaterThan(BIGQUERY_WAIT_MS);
	});

	it("fails the sync, rather than recording zero, when the query never finishes", async () => {
		json.mockResolvedValue({ jobComplete: false, jobReference: { jobId: "stuck" } });
		await expect(syncGcpBilling(key, window, opts)).rejects.toThrow(/did not finish.*nothing was recorded/);
		expect(json).toHaveBeenCalledTimes(MAX_POLLS + 1);
	});

	it("fails the sync when an unfinished query has no job to wait on, or the job failed", async () => {
		json.mockResolvedValueOnce({ jobComplete: false });
		await expect(syncGcpBilling(key, window, opts)).rejects.toThrow(/nothing was recorded/);
		json.mockReset();
		json
			.mockResolvedValueOnce({ jobComplete: false, jobReference: { jobId: "bad" } })
			.mockResolvedValueOnce({ jobComplete: true, errors: [{ message: "Access Denied: Table acme-prod:billing.x" }] });
		await expect(syncGcpBilling(key, window, opts)).rejects.toThrow(/BigQuery: Access Denied/);
	});

	it("refuses a table that is not project.dataset.table", async () => {
		await expect(syncGcpBilling(key, window, { billingTable: "billing", tokenFor: async () => "t", ...net })).rejects.toThrow(/project\.dataset\.table/);
	});
});

describe("cloudSpend", () => {
	it("reads only cloud rows, and says how much of the bill is AI services", async () => {
		read.mockImplementation(async ({ query }: { query: string }) => {
			expect(query).toContain(CLOUD_SOURCES);
			expect(query).toContain("database_config_id = 'db-1'");
			if (query.includes("GROUP BY source, product, item")) {
				return { err: null, data: [{ source: "aws_costs", product: "AWS", item: "Amazon Relational Database Service", currency: "USD", amount: "120" }, { source: "aws_costs", product: "AWS", item: "Amazon Bedrock", currency: "USD", amount: "30" }, { source: "gcp_costs", product: "Google Cloud", item: "Vertex AI", currency: "USD", amount: "50" }] };
			}
			if (query.includes("GROUP BY product, project")) return { err: null, data: [{ product: "AWS", project: "payments", amount: "150" }] };
			if (query.includes("GROUP BY day, item")) return { err: null, data: [{ day: "2026-09-01", item: "Amazon Bedrock", amount: "30" }, { day: "2026-09-01", item: "Amazon Relational Database Service", amount: "120" }, { day: "2026-09-02", item: "Vertex AI", amount: "50" }] };
			return { err: null, data: [] };
		});
		const r = await cloudSpend("db-1", window);
		expect(r.connected).toBe(true);
		expect(r.total).toBe(200);
		expect(r.ai).toEqual({ amount: 80, share: 0.4 });
		expect(r.byProvider).toEqual([
			{ source: "aws_costs", product: "AWS", amount: 150, aiAmount: 30 },
			{ source: "gcp_costs", product: "Google Cloud", amount: 50, aiAmount: 50 },
		]);
		expect(r.byService.find((s) => s.service === "Amazon Bedrock")?.ai).toBe(true);
		expect(r.byService.find((s) => s.service === "Amazon Relational Database Service")?.ai).toBe(false);
		expect(r.byDay).toEqual([
			{ day: "2026-09-01", amount: 150, aiAmount: 30 },
			{ day: "2026-09-02", amount: 50, aiAmount: 50 },
		]);
		expect(isAiService("Azure OpenAI")).toBe(true);
		expect(isAiService("Virtual Machines")).toBe(false);
	});

	it("reads as not connected before any cloud connector has synced", async () => {
		read.mockResolvedValue({ err: null, data: [] });
		const r = await cloudSpend("db-1", window);
		expect(r.connected).toBe(false);
		expect(r.ai.share).toBeNull();
	});
});
