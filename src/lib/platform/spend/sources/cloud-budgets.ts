import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { LimitRow, SpendSourceError } from "../types";
import { signAws, type AwsCredentials, type AzureCredentials } from "./cloud";

// SHIELD: vendor spend limits — the budgets set in a cloud's own billing
// console, with the spend the cloud counts against each, read by the cloud
// cost connectors with the access they already have.

const MAX_PAGES = 50;

const amountOf = (v: unknown) => {
	const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
	return Number.isFinite(n) ? n : null;
};

/** A cloud's period names as Shield360's. */
const PERIODS: Record<string, string> = {
	daily: "daily",
	monthly: "monthly",
	quarterly: "quarterly",
	annually: "yearly",
	billingmonth: "monthly",
	billingquarter: "quarterly",
	billingannual: "yearly",
};
const periodOf = (raw: unknown) => PERIODS[String(raw || "").toLowerCase()] ?? (String(raw || "").toLowerCase().slice(0, 16) || "monthly");

// ---------------------------------------------------------------- Azure

type AzureBudget = {
	id?: string;
	name?: string;
	properties?: {
		category?: string;
		amount?: number | string;
		timeGrain?: string;
		currentSpend?: { amount?: number | string; unit?: string } | null;
		timePeriod?: { startDate?: string; endDate?: string } | null;
	};
};

/**
 * Each subscription's cost budgets, from Azure Consumption. The Cost
 * Management Reader role the cost connectors already need can read them.
 */
export async function azureBudgets(management: string, token: string, subscriptions: string[], o: NetworkPolicy): Promise<LimitRow[]> {
	const limits: LimitRow[] = [];
	for (const sub of subscriptions) {
		let url: string | undefined = `${management}/subscriptions/${encodeURIComponent(sub)}/providers/Microsoft.Consumption/budgets?api-version=2023-05-01`;
		for (let i = 0; url && i < MAX_PAGES; i++) {
			const res: { value?: AzureBudget[]; nextLink?: string } = await gatewayJson<{ value?: AzureBudget[]; nextLink?: string }>(
				url,
				{ headers: { Authorization: `Bearer ${token}` } },
				o
			).catch((error) => {
				throw new SpendSourceError(`Reading Azure budgets failed (needs Cost Management Reader): ${(error as Error).message}`);
			});
			for (const b of res.value || []) {
				const p = b.properties || {};
				if (!b.id || (p.category && p.category.toLowerCase() !== "cost")) continue;
				limits.push({
					scopeType: "account",
					scopeId: b.id.toLowerCase(),
					subject: b.name || b.id,
					subjectName: "",
					amount: amountOf(p.amount),
					currency: (p.currentSpend?.unit || "USD").toUpperCase(),
					period: periodOf(p.timeGrain),
					origin: "budget",
					originDetail: sub,
					spent: amountOf(p.currentSpend?.amount),
					resetsAt: null,
				});
			}
			// Only follow Azure's own management host.
			url = res.nextLink && res.nextLink.startsWith(`${management}/`) ? res.nextLink : undefined;
		}
	}
	return limits;
}

/** Signs in with the connector's app registration, then reads the budgets. */
export async function azureBudgetsFor(
	c: AzureCredentials,
	subscriptions: string[],
	o: { authorityBase?: string; managementBase?: string } & NetworkPolicy
): Promise<LimitRow[]> {
	const subs = subscriptions.filter((s) => /^[0-9a-fA-F-]{36}$/.test(s));
	if (!c.tenantId || !c.clientId || !c.clientSecret || !subs.length) return [];
	const authority = (o.authorityBase || "https://login.microsoftonline.com").replace(/\/+$/, "");
	const management = (o.managementBase || "https://management.azure.com").replace(/\/+$/, "");
	const auth = await gatewayJson<{ access_token?: string }>(
		`${authority}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret, scope: "https://management.azure.com/.default" }).toString(),
		},
		o
	);
	if (!auth.access_token) throw new SpendSourceError("Azure returned no access token.");
	return azureBudgets(management, auth.access_token, subs, o);
}

// ---------------------------------------------------------------- AWS

type AwsBudget = {
	BudgetName?: string;
	BudgetType?: string;
	TimeUnit?: string;
	BudgetLimit?: { Amount?: string; Unit?: string } | null;
	CalculatedSpend?: { ActualSpend?: { Amount?: string; Unit?: string } | null } | null;
};

/**
 * The account's cost budgets and what each has spent, from AWS Budgets
 * (DescribeBudgets). Needs budgets:ViewBudget and the account id.
 */
export async function awsBudgets(c: AwsCredentials, accountId: string, o: { endpoint?: string } & NetworkPolicy): Promise<LimitRow[]> {
	if (!/^\d{12}$/.test(accountId)) throw new SpendSourceError("The AWS account id is 12 digits.");
	const endpoint = (o.endpoint || "https://budgets.amazonaws.com").replace(/\/+$/, "");
	const host = new URL(endpoint).host;
	const limits: LimitRow[] = [];
	let next = "";
	for (let i = 0; i < MAX_PAGES; i++) {
		const body = JSON.stringify({ AccountId: accountId, MaxResults: 100, ...(next ? { NextToken: next } : {}) });
		const headers = signAws(c, { host, region: "us-east-1", service: "budgets", target: "AWSBudgetServiceGateway.DescribeBudgets", body });
		const res = await gatewayJson<{ Budgets?: AwsBudget[]; NextToken?: string }>(endpoint, { method: "POST", headers, body }, o).catch((error) => {
			throw new SpendSourceError(`Reading AWS budgets failed (needs budgets:ViewBudget): ${(error as Error).message}`);
		});
		for (const b of res.Budgets || []) {
			if (!b.BudgetName || (b.BudgetType && b.BudgetType !== "COST")) continue;
			limits.push({
				scopeType: "account",
				scopeId: b.BudgetName,
				subject: b.BudgetName,
				subjectName: "",
				amount: amountOf(b.BudgetLimit?.Amount),
				currency: (b.BudgetLimit?.Unit || "USD").toUpperCase(),
				period: periodOf(b.TimeUnit),
				origin: "budget",
				originDetail: accountId,
				spent: amountOf(b.CalculatedSpend?.ActualSpend?.Amount),
				resetsAt: null,
			});
		}
		if (!res.NextToken) break;
		next = res.NextToken;
	}
	return limits;
}
