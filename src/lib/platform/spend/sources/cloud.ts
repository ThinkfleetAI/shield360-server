import { createHash, createHmac } from "crypto";
import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { CostRow, SpendResult, SpendSourceError, SpendWindow, cost, dayOf } from "../types";

// Cloud spend from the clouds' own cost data: Azure OpenAI and AI Foundry
// through Azure Cost Management, Amazon Bedrock through AWS Cost Explorer,
// and, with a different shape, every service on either cloud for the Cloud
// screen. Google Cloud is in gcp.ts.

// ---------------------------------------------------------------- Azure

const AZURE_AI_SERVICES = ["Azure OpenAI", "Cognitive Services", "Foundry Models", "Azure AI Foundry Models", "Azure AI services"];

type AzureQueryResult = { properties?: { columns?: { name: string }[]; rows?: unknown[][]; nextLink?: string | null } };

/**
 * What a Cost Management query asks for and how its rows become cost rows.
 * The AI shape is Azure OpenAI and AI Foundry by resource group and meter;
 * the whole-cloud shape is every service by resource group or by tag.
 */
type AzureShape = {
	product: string;
	grouping: { type: "Dimension" | "TagKey"; name: string }[];
	filter?: { dimensions: { name: string; operator: string; values: string[] } };
	/** Column holding the project (a resource group, or a tag), and the item (a meter, or a service). */
	projectColumn: string;
	itemColumn: string;
};

const AZURE_AI_SHAPE: AzureShape = {
	product: "Azure OpenAI",
	grouping: [
		{ type: "Dimension", name: "ResourceGroupName" },
		{ type: "Dimension", name: "MeterSubCategory" },
	],
	filter: { dimensions: { name: "ServiceName", operator: "In", values: AZURE_AI_SERVICES } },
	projectColumn: "ResourceGroupName",
	itemColumn: "MeterSubCategory",
};

function azureAllShape(tagKey: string): AzureShape {
	return {
		product: "Azure",
		grouping: [{ type: "Dimension", name: "ServiceName" }, tagKey ? { type: "TagKey", name: tagKey } : { type: "Dimension", name: "ResourceGroupName" }],
		// Cost Management returns a tag grouping in a column named "Tag".
		projectColumn: tagKey ? "Tag" : "ResourceGroupName",
		itemColumn: "ServiceName",
	};
}

/** `"project":"payments"` or `project:payments` → payments; an untagged row is "(untagged)". */
export function azureTagValue(raw: string): string {
	const text = String(raw ?? "").trim();
	if (!text) return "(untagged)";
	const idx = text.indexOf(":");
	const value = (idx >= 0 ? text.slice(idx + 1) : text).replace(/^["']|["']$/g, "").trim();
	return value || "(untagged)";
}

async function queryAzure(management: string, token: string, sub: string, window: SpendWindow, o: NetworkPolicy, shape: AzureShape = AZURE_AI_SHAPE): Promise<CostRow[]> {
	const costs: CostRow[] = [];
	const body = {
		type: "ActualCost",
		timeframe: "Custom",
		timePeriod: { from: window.start.toISOString(), to: window.end.toISOString() },
		dataset: {
			granularity: "Daily",
			aggregation: { totalCost: { name: "Cost", function: "Sum" } },
			grouping: shape.grouping,
			...(shape.filter ? { filter: shape.filter } : {}),
		},
	};
	let url: string | undefined = `${management}/subscriptions/${sub}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`;
	for (let page = 0; url && page < 50; page++) {
		const res: AzureQueryResult = await gatewayJson<AzureQueryResult>(
			url,
			{ method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) },
			o
		).catch((error) => {
			throw new SpendSourceError(`Azure Cost Management failed for ${sub} (needs Cost Management Reader): ${(error as Error).message}`);
		});
		const columns = (res.properties?.columns || []).map((col: { name: string }) => col.name.toLowerCase());
		const at = (name: string) => columns.indexOf(name.toLowerCase());
		for (const row of res.properties?.rows || []) {
			const amount = Number(row[at("Cost")]) || 0;
			if (!amount) continue;
			const date = String(row[at("UsageDate")] ?? "");
			const project = String(row[at(shape.projectColumn)] ?? "");
			costs.push(
				cost({
					day: /^\d{8}$/.test(date) ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}` : date.slice(0, 10),
					product: shape.product,
					project: shape.projectColumn === "Tag" ? azureTagValue(project) : project,
					item: String(row[at(shape.itemColumn)] ?? ""),
					amount,
					currency: String(row[at("Currency")] ?? "USD") || "USD",
				})
			);
		}
		url = res.properties?.nextLink || undefined;
	}
	return costs;
}

export type AzureCredentials = { tenantId: string; clientId: string; clientSecret: string };

/** Azure Cost Management query per subscription. The app needs Cost Management Reader on each. */
export async function syncAzureAI(
	c: AzureCredentials,
	subscriptions: string[],
	window: SpendWindow,
	o: { authorityBase?: string; managementBase?: string } & NetworkPolicy
): Promise<SpendResult> {
	return syncAzureWith(c, subscriptions, window, o, AZURE_AI_SHAPE);
}

/** Every Azure service, by resource group or by tag: the whole bill, for Costs → Cloud. */
export async function syncAzureCosts(
	c: AzureCredentials,
	subscriptions: string[],
	window: SpendWindow,
	o: { authorityBase?: string; managementBase?: string; tagKey?: string } & NetworkPolicy
): Promise<SpendResult> {
	return syncAzureWith(c, subscriptions, window, o, azureAllShape(o.tagKey || ""));
}

async function syncAzureWith(
	c: AzureCredentials,
	subscriptions: string[],
	window: SpendWindow,
	o: { authorityBase?: string; managementBase?: string } & NetworkPolicy,
	shape: AzureShape
): Promise<SpendResult> {
	if (!c.tenantId || !c.clientId || !c.clientSecret) throw new SpendSourceError("Set the tenant id, client id and client secret.");
	const subs = subscriptions.filter((s) => /^[0-9a-fA-F-]{36}$/.test(s));
	if (!subs.length) throw new SpendSourceError("Name at least one Azure subscription id.");
	const authority = (o.authorityBase || "https://login.microsoftonline.com").replace(/\/+$/, "");
	const management = (o.managementBase || "https://management.azure.com").replace(/\/+$/, "");
	const auth = await gatewayJson<{ access_token?: string }>(
		`${authority}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "client_credentials",
				client_id: c.clientId,
				client_secret: c.clientSecret,
				scope: "https://management.azure.com/.default",
			}).toString(),
		},
		o
	).catch((error) => {
		throw new SpendSourceError(`Azure sign-in failed: ${(error as Error).message}`);
	});
	if (!auth.access_token) throw new SpendSourceError("Azure returned no access token.");

	const costs: CostRow[] = [];
	for (const sub of subs) {
		// Cost Management answers at most a year per query: read a year at a time,
		// newest first, and stop at the first year it has nothing for (or refuses).
		for (let to = window.end, first = true; to > window.start; first = false) {
			const from = new Date(Math.max(window.start.getTime(), to.getTime() - 365 * 86_400_000));
			let rows: CostRow[];
			try {
				rows = await queryAzure(management, auth.access_token, sub, { start: from, end: to }, o, shape);
			} catch (error) {
				if (first) throw error;
				break;
			}
			costs.push(...rows);
			if (!first && !rows.length) break;
			to = from;
		}
	}
	return { costs, seats: [] };
}

// ---------------------------------------------------------------- AWS

export type AwsCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");
const hmac = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data).digest();

/** AWS Signature Version 4 headers for a JSON POST. */
export function signAws(
	c: AwsCredentials,
	req: { host: string; region: string; service: string; target: string; body: string },
	now = new Date()
): Record<string, string> {
	const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
	const date = amzDate.slice(0, 8);
	const headers: Record<string, string> = {
		"content-type": "application/x-amz-json-1.1",
		host: req.host,
		"x-amz-date": amzDate,
		"x-amz-target": req.target,
		...(c.sessionToken ? { "x-amz-security-token": c.sessionToken } : {}),
	};
	const names = Object.keys(headers).sort();
	const canonical = ["POST", "/", "", ...names.map((n) => `${n}:${headers[n]}`), "", names.join(";"), sha256(req.body)].join("\n");
	const scope = `${date}/${req.region}/${req.service}/aws4_request`;
	const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
	const key = hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, date), req.region), req.service), "aws4_request");
	const signature = createHmac("sha256", key).update(toSign).digest("hex");
	return {
		...headers,
		authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
	};
}

type CostGroup = { Keys?: string[]; Metrics?: { UnblendedCost?: { Amount?: string; Unit?: string } } };

/**
 * Amazon Bedrock spend from Cost Explorer: every service with "Bedrock" in its
 * name, which includes the marketplace models ("Claude … (Amazon Bedrock
 * Edition)"). Those services are looked up first (ce:GetDimensionValues) and
 * the cost query filtered to them (ce:GetCostAndUsage). Cost Explorer charges
 * per request.
 */
export async function syncBedrock(c: AwsCredentials, window: SpendWindow, o: { endpoint?: string } & NetworkPolicy): Promise<SpendResult> {
	return syncCostExplorerWith(c, window, o, AWS_BEDROCK_SHAPE);
}

/** Every AWS service, by cost allocation tag or by account: the whole bill, for Costs → Cloud. */
export async function syncAwsCosts(c: AwsCredentials, window: SpendWindow, o: { endpoint?: string; tagKey?: string } & NetworkPolicy): Promise<SpendResult> {
	return syncCostExplorerWith(c, window, o, awsAllShape(o.tagKey || ""));
}

/** What a Cost Explorer query groups by and how its groups become cost rows. */
type AwsShape = {
	product: string;
	groupBy: { Type: "DIMENSION" | "TAG"; Key: string }[];
	/** Keep only these services (a regex), or every service. */
	keep?: RegExp;
	/**
	 * Ask Cost Explorer only for the services whose names contain this, by
	 * filtering on SERVICE in the request, rather than reading every service
	 * and dropping most of them.
	 */
	serviceSearch?: string;
	/** Which group key is the project and which the item. */
	project: (keys: string[]) => string;
	item: (keys: string[]) => string;
};

const AWS_BEDROCK_SHAPE: AwsShape = {
	product: "Amazon Bedrock",
	groupBy: [
		{ Type: "DIMENSION", Key: "SERVICE" },
		{ Type: "DIMENSION", Key: "USAGE_TYPE" },
	],
	keep: /bedrock/i,
	serviceSearch: "Bedrock",
	project: ([service = ""]) => service,
	item: ([, usageType = ""]) => usageType,
};

/** Cost Explorer spells a tag group as `Key$value`, and an untagged resource as `Key$`. */
export function awsTagValue(raw: string): string {
	const text = String(raw ?? "");
	const idx = text.indexOf("$");
	const value = (idx >= 0 ? text.slice(idx + 1) : text).trim();
	return value || "(untagged)";
}

function awsAllShape(tagKey: string): AwsShape {
	return {
		product: "AWS",
		groupBy: [{ Type: "DIMENSION", Key: "SERVICE" }, tagKey ? { Type: "TAG", Key: tagKey } : { Type: "DIMENSION", Key: "LINKED_ACCOUNT" }],
		project: ([, second = ""]) => (tagKey ? awsTagValue(second) : second),
		item: ([service = ""]) => service,
	};
}

async function syncCostExplorerWith(c: AwsCredentials, window: SpendWindow, o: { endpoint?: string } & NetworkPolicy, shape: AwsShape): Promise<SpendResult> {
	if (!c.accessKeyId || !c.secretAccessKey) throw new SpendSourceError("Set the access key id and secret access key.");
	const endpoint = (o.endpoint || "https://ce.us-east-1.amazonaws.com").replace(/\/+$/, "");
	const host = new URL(endpoint).host;
	const monthsBack = (months: number) => {
		const d = new Date(window.end);
		d.setUTCMonth(d.getUTCMonth() - months);
		d.setUTCDate(1);
		return d;
	};
	// Oldest first: the whole window, then what multi-year history allows, then the default 14 months.
	const starts = [window.start, monthsBack(37), monthsBack(13)].filter((d, i, all) => d >= window.start && all.findIndex((x) => x.getTime() === d.getTime()) === i);
	let lastError: unknown;
	for (const start of starts) {
		try {
			return { costs: await queryCostExplorer(c, endpoint, host, { start, end: window.end }, o, shape), seats: [] };
		} catch (error) {
			lastError = error;
			// Only a range the account does not keep is worth retrying with a later start.
			if (!/historical|ValidationException|start date|time period/i.test((error as Error).message)) break;
		}
	}
	throw lastError;
}

/**
 * The exact SERVICE values Cost Explorer knows in the window whose names
 * contain `search` (GetDimensionValues), so the cost query can filter on them.
 * Service names change ("Claude 3.5 Sonnet (Amazon Bedrock Edition)"), so they
 * are looked up rather than listed here.
 */
async function costExplorerServices(c: AwsCredentials, endpoint: string, host: string, window: SpendWindow, o: NetworkPolicy, search: string, keep?: RegExp): Promise<string[]> {
	const services = new Set<string>();
	let token = "";
	for (let page = 0; page < 20; page++) {
		const body = JSON.stringify({
			TimePeriod: { Start: dayOf(window.start), End: dayOf(window.end) },
			Dimension: "SERVICE",
			Context: "COST_AND_USAGE",
			SearchString: search,
			...(token ? { NextPageToken: token } : {}),
		});
		const headers = signAws(c, { host, region: "us-east-1", service: "ce", target: "AWSInsightsIndexService.GetDimensionValues", body });
		const res = await gatewayJson<{ DimensionValues?: { Value?: string }[]; NextPageToken?: string }>(`${endpoint}/`, { method: "POST", headers, body }, o).catch((error) => {
			throw new SpendSourceError(`AWS Cost Explorer failed (needs ce:GetDimensionValues and ce:GetCostAndUsage): ${(error as Error).message}`);
		});
		for (const item of res.DimensionValues || []) {
			const value = String(item.Value || "");
			if (value && (!keep || keep.test(value))) services.add(value);
		}
		if (!res.NextPageToken) break;
		token = res.NextPageToken;
	}
	return Array.from(services).sort();
}

async function queryCostExplorer(c: AwsCredentials, endpoint: string, host: string, window: SpendWindow, o: NetworkPolicy, shape: AwsShape = AWS_BEDROCK_SHAPE): Promise<CostRow[]> {
	const costs: CostRow[] = [];
	// SHIELD: filter by SERVICE in the request; a window with none of the
	// services has no cost to read. A key without ce:GetDimensionValues (it was
	// not needed before) still syncs: the query then reads every service and
	// keeps the matching ones, as it used to.
	const services = shape.serviceSearch
		? await costExplorerServices(c, endpoint, host, window, o, shape.serviceSearch, shape.keep).catch(() => null)
		: null;
	if (services && !services.length) return costs;
	let token = "";
	for (let page = 0; page < 200; page++) {
		const body = JSON.stringify({
			TimePeriod: { Start: dayOf(window.start), End: dayOf(window.end) },
			Granularity: "DAILY",
			Metrics: ["UnblendedCost"],
			GroupBy: shape.groupBy,
			...(services ? { Filter: { Dimensions: { Key: "SERVICE", Values: services } } } : {}),
			...(token ? { NextPageToken: token } : {}),
		});
		const headers = signAws(c, { host, region: "us-east-1", service: "ce", target: "AWSInsightsIndexService.GetCostAndUsage", body });
		const res = await gatewayJson<{ ResultsByTime?: { TimePeriod?: { Start?: string }; Groups?: CostGroup[] }[]; NextPageToken?: string }>(
			`${endpoint}/`,
			{ method: "POST", headers, body },
			o
		).catch((error) => {
			throw new SpendSourceError(`AWS Cost Explorer failed (needs ce:GetCostAndUsage): ${(error as Error).message}`);
		});
		for (const period of res.ResultsByTime || []) {
			for (const group of period.Groups || []) {
				const keys = group.Keys || [];
				if (shape.keep && !shape.keep.test(keys[0] || "")) continue;
				const amount = Number(group.Metrics?.UnblendedCost?.Amount) || 0;
				if (!amount) continue;
				costs.push(
					cost({
						day: period.TimePeriod?.Start || "",
						product: shape.product,
						project: shape.project(keys),
						item: shape.item(keys),
						amount,
						currency: group.Metrics?.UnblendedCost?.Unit || "USD",
					})
				);
			}
		}
		if (!res.NextPageToken) break;
		token = res.NextPageToken;
	}
	return costs;
}
