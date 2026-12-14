import { base316Config } from "@/lib/base316/config";
import type { Base316FeatureEvaluation } from "@/lib/base316/plans";

// Secret-key calls to Base316's operator API, with a timeout.
//
// Every path segment that came from outside is encoded by the caller with
// `segment()`. The secret key is sent and never logged: an error carries the
// path and the status only.

const DEFAULT_TIMEOUT_MS = 5_000;

export class Base316RequestError extends Error {
	constructor(
		readonly path: string,
		readonly status: number
	) {
		super(`Base316 ${path} failed: HTTP ${status}`);
	}
}

/** One path segment, refused unless it is a plain id. */
export function segment(value: string): string {
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error("Refusing an unexpected Base316 id");
	return encodeURIComponent(value);
}

export async function base316Request<T>(
	path: string,
	// SHIELD: usage reporting — `headers` carries the idempotency key of a usage event.
	init: { method?: string; body?: unknown; query?: Record<string, string>; timeoutMs?: number; headers?: Record<string, string> } = {}
): Promise<T> {
	const { apiUrl, secretKey } = base316Config();
	const url = new URL(`${apiUrl}${path}`);
	for (const [key, value] of Object.entries(init.query || {})) url.searchParams.set(key, value);
	const response = await fetch(url.toString(), {
		method: init.method || "GET",
		headers: {
			// Extra headers first: they can never replace the content type or the key.
			...(init.headers || {}),
			"content-type": "application/json",
			authorization: `Bearer ${secretKey}`,
		},
		...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
		cache: "no-store",
		signal: AbortSignal.timeout(init.timeoutMs ?? DEFAULT_TIMEOUT_MS),
	});
	if (!response.ok) throw new Base316RequestError(path, response.status);
	return (await response.json()) as T;
}

// ------------------------------------------------------------------ shapes
//
// The subset of Base316's responses read here, from @base316/sdk 0.2.0
// (SubscriptionRecord, Customer, RuntimeOrganization, InvitationPreview).

export type Base316Subscription = {
	id: string;
	customerId: string;
	planVersionId: string;
	/** ACTIVE | TRIALING | PAST_DUE | PAUSED | CANCELED */
	status: string;
	quantity: number;
	currentPeriodStart: string;
	currentPeriodEnd: string;
	cancelAtPeriodEnd: boolean;
	trialEndsAt: string | null;
	canceledAt: string | null;
	createdAt: string;
	planVersion?: { planId?: string; plan?: { key?: string; name?: string } };
	/** SHIELD: cloud marketplaces — BASE316, or the cloud whose marketplace bills it (AWS | AZURE | GCP). */
	billedThrough?: string;
};

// SHIELD: plans (SaaS) — every feature as Base316 evaluates it for the
// customer now: the plan's entitlements plus what the subscription's addons
// grant, scaled by their quantities (Base316 #325). Where the allowances are
// read from.
export async function customerEntitlements(customerId: string): Promise<Base316FeatureEvaluation[]> {
	const page = await base316Request<{ data?: unknown }>(`/v1/customers/${segment(customerId)}/entitlements`);
	return Array.isArray(page?.data)
		? (page.data as Base316FeatureEvaluation[]).filter((row) => row && typeof row === "object" && typeof row.featureKey === "string")
		: [];
}

export type Base316Customer = {
	id: string;
	externalId: string | null;
	runtimeOrganizationId?: string | null;
};

export const getSubscription = (id: string) =>
	base316Request<Base316Subscription>(`/v1/subscriptions/${segment(id)}`);

export async function listSubscriptions(customerId: string): Promise<Base316Subscription[]> {
	const page = await base316Request<{ data: Base316Subscription[] }>("/v1/subscriptions", {
		query: { customerId, limit: "20" },
	});
	return Array.isArray(page?.data) ? page.data : [];
}

export async function customerByExternalId(externalId: string): Promise<Base316Customer | null> {
	const page = await base316Request<{ data: Base316Customer[] }>("/v1/customers", {
		query: { externalId, limit: "1" },
	});
	return page?.data?.[0] ?? null;
}

export const getCustomer = (id: string) => base316Request<Base316Customer>(`/v1/customers/${segment(id)}`);

export type Base316User = { id: string; externalId: string | null; email: string | null; name: string | null };

export const getUser = (id: string) => base316Request<Base316User>(`/v1/users/${segment(id)}`);

export type Base316Organization = { id: string; externalId: string | null; name: string };

export const createOrganization = (input: { name: string; externalId: string }) =>
	base316Request<Base316Organization>("/v1/organizations", { method: "POST", body: input });

/** The tenant carrying our organisation id, found by searching its external id. */
export async function organizationByExternalId(externalId: string): Promise<Base316Organization | null> {
	const page = await base316Request<{ data: Base316Organization[] }>("/v1/organizations", {
		query: { query: externalId, limit: "10" },
	});
	return (page?.data || []).find((org) => org.externalId === externalId) ?? null;
}

/** Without a role the tenant's default applies (Base316's rule). */
export const addOrganizationMember = (organizationId: string, userId: string, roleId?: string) =>
	base316Request<{ id: string }>(`/v1/organizations/${segment(organizationId)}/members`, {
		method: "POST",
		body: roleId ? { userId, roleId } : { userId },
	});

/** Point the billing account at the tenant sharing our organisation id (both are ours). */
export const linkCustomerToTenant = (customerId: string, tenantExternalId: string) =>
	base316Request<Base316Customer>(`/v1/customers/${segment(customerId)}`, {
		method: "PATCH",
		body: { runtimeOrganizationExternalId: tenantExternalId },
	});

/** What an invitation token is for. Not found for a missing, spent or withdrawn one. */
export const previewInvitation = (token: string) =>
	base316Request<{ ok?: boolean; organizationName: string; email: string; roleName: string }>(
		`/v1/invitations/${encodeURIComponent(token)}`
	);

// SHIELD: usage reporting — recording usage against a meter (@base316/sdk
// 0.2.0 `events.record`: POST /v1/events). The idempotency key is required
// and sent both in the body and as the `idempotency-key` header, as the SDK
// does: a retry after a timeout must not count the same usage twice.
// `duplicate: true` means Base316 already had it.

export type Base316UsageEvent = {
	event: string;
	idempotencyKey: string;
	/** Our organisation id: the Base316 customer's externalId. */
	externalId: string;
	payload: Record<string, unknown>;
	occurredAt: string;
};

export const recordUsageEvent = (input: Base316UsageEvent) =>
	base316Request<{ id: string; duplicate: boolean }>("/v1/events", {
		method: "POST",
		body: input,
		headers: { "idempotency-key": input.idempotencyKey },
	});
