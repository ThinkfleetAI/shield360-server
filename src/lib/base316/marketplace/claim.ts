import prisma from "@/lib/prisma";
import { base316Request, Base316RequestError } from "@/lib/base316/api";
import { BASE316_PROVIDER, type MarketplaceProvider } from "./landing";

// SHIELD: cloud marketplaces — the claim: Base316 resolves the purchase token
// with the cloud, records the purchase, tells the cloud it is fulfilled and
// opens the subscription billed through it (Base316 POST
// /v1/marketplace/{provider}/claim, secret key, server only). The customer is
// the organization (Base316 externalId = organization id,
// lib/base316/customers.ts). Idempotent at Base316: a double submit attaches
// once; a purchase already attached to another organization is refused.

export type ClaimOutcome =
	| { ok: true; status: "PENDING" | "ACTIVE" | "SUSPENDED" | "CANCELED"; billedThrough: "AWS" | "AZURE" | "GCP"; subscriptionId: string | null }
	| { ok: false; reason: "invalid_token" | "not_found" | "conflict" | "unavailable" | "error"; httpStatus: number };

type Base316Claim = { marketplaceSubscriptionId?: unknown; subscriptionId?: unknown; status?: unknown; billedThrough?: unknown };

const STATUSES = ["PENDING", "ACTIVE", "SUSPENDED", "CANCELED"] as const;

export type ClaimDeps = { request: typeof base316Request };
const liveDeps: ClaimDeps = { request: base316Request };

/**
 * Claims the purchase for the organization. `replaceExisting` ends a live
 * Base316-billed subscription in its favor: the route passes it only when that
 * subscription is the free plan, never a paid one.
 */
export async function claimPurchase(organisationId: string, provider: MarketplaceProvider, token: string, replaceExisting: boolean, deps: ClaimDeps = liveDeps): Promise<ClaimOutcome> {
	let res: Base316Claim;
	try {
		res = await deps.request<Base316Claim>(`/v1/marketplace/${BASE316_PROVIDER[provider]}/claim`, {
			method: "POST",
			body: { token, externalId: organisationId, ...(replaceExisting ? { replaceExisting: true } : {}) },
			timeoutMs: 15_000,
		});
	} catch (err) {
		if (err instanceof Base316RequestError) {
			if (err.status === 400) return { ok: false, reason: "invalid_token", httpStatus: 400 };
			if (err.status === 404) return { ok: false, reason: "not_found", httpStatus: 404 };
			if (err.status === 409) return { ok: false, reason: "conflict", httpStatus: 409 };
			if (err.status === 503) return { ok: false, reason: "unavailable", httpStatus: 503 };
		}
		return { ok: false, reason: "error", httpStatus: 502 };
	}
	const status = STATUSES.find((s) => s === res.status) ?? "PENDING";
	const billedThrough = BASE316_PROVIDER[provider];
	// Recorded now so Billing says so at once; the subscription.created webhook confirms it.
	await prisma.organisationPlan.upsert({ where: { organisationId }, create: { organisationId, billedThrough }, update: { billedThrough } });
	return { ok: true, status, billedThrough, subscriptionId: typeof res.subscriptionId === "string" ? res.subscriptionId : null };
}

/** The secret-store command for the cloud the Edge image reads its enrollment token from (deploy/edge/marketplace). */
export const SECRET_STORE_COMMANDS: Record<MarketplaceProvider, string> = {
	aws: "read -rs SHIELD360_EDGE_TOKEN && aws ssm put-parameter --name /shield360/edge/enrollment-token --type SecureString --value \"$SHIELD360_EDGE_TOKEN\"",
	azure: "read -rs SHIELD360_EDGE_TOKEN && az keyvault secret set --vault-name <your-vault> --name shield360-edge-token --value \"$SHIELD360_EDGE_TOKEN\" --output none",
	gcp: "read -rs SHIELD360_EDGE_TOKEN && printf '%s' \"$SHIELD360_EDGE_TOKEN\" | gcloud secrets create shield360-edge-token --data-file=-",
};
