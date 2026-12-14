import { createHmac } from "crypto";

// SHIELD: cost per end customer — the customer ids a builder's apps tag their
// AI calls with (Shield360.setCustomer / shield360.customer in the SDKs), and
// what of them is kept.
//
//   shield360.customer.tenant_id   the builder's customer. Kept as given
//                                  (it is how the builder names a customer
//                                  and maps it to billing) unless the
//                                  organisation opts to hash tenant ids.
//   shield360.customer.user_id     an end user inside that customer. Personal
//                                  data, so it is only ever stored as a keyed
//                                  hash under the organisation's own key
//                                  (the AI account identity key); without a
//                                  key it is dropped, never kept raw.
//
// Applied at ingest to the decoded OTLP request (retention/apply.ts), before
// rows are made or anything is forwarded, on every OTLP entrance. Values are
// never logged.

export const CUSTOMER_TENANT_ATTRIBUTE = "shield360.customer.tenant_id";
export const CUSTOMER_USER_ATTRIBUTE = "shield360.customer.user_id";

/** The longest customer id kept; the SDKs drop longer ones too. */
export const MAX_CUSTOMER_ID = 256;

const HASHED = /^(th|uh)_[0-9a-f]{32}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A customer id as it may be stored or looked up: trimmed, 1–256 characters, no control characters. */
export function customerIdOf(value: unknown): string | null {
	const text = typeof value === "number" && Number.isFinite(value) ? String(value) : value;
	if (typeof text !== "string") return null;
	const trimmed = text.trim();
	if (!trimmed || trimmed.length > MAX_CUSTOMER_ID || CONTROL.test(trimmed)) return null;
	return trimmed;
}

/** Whether a value is already one of our keyed hashes (written by an earlier pass). */
export const isHashedCustomerId = (value: string) => HASHED.test(value);

/**
 * The keyed hash a customer id is stored as: HMAC-SHA256 under the
 * organisation's key, 32 hex characters, prefixed th_ (tenant) or uh_ (user).
 * "" without a key: an unkeyed hash of a user id is reversed by hashing a
 * list of user ids.
 */
export function customerIdHash(key: string | null | undefined, kind: "tenant" | "user", value: string): string {
	if (!key || !value) return "";
	const digest = createHmac("sha256", key).update(`end-customer:${kind}:${value}`, "utf8").digest("hex").slice(0, 32);
	return `${kind === "tenant" ? "th" : "uh"}_${digest}`;
}

export type CustomerIdentityPolicy = {
	/** The organisation's account hash key; absent when it could not be read. */
	hashKey?: string;
	/** Hash tenant ids as well as user ids. */
	hashTenants: boolean;
	/** The setting could not be read: keep neither id (fail closed). */
	unknown?: boolean;
};

/** How a stored tenant id is made from the one an app sent, under a policy. Null: not kept. */
export function storedTenantId(value: unknown, policy: CustomerIdentityPolicy): string | null {
	const id = customerIdOf(value);
	if (!id || policy.unknown) return null;
	if (!policy.hashTenants) return id;
	if (isHashedCustomerId(id)) return id;
	return customerIdHash(policy.hashKey, "tenant", id) || null;
}

/** How a stored user id is made: always a keyed hash, or not kept. */
export function storedUserId(value: unknown, policy: CustomerIdentityPolicy): string | null {
	const id = customerIdOf(value);
	if (!id || policy.unknown) return null;
	if (isHashedCustomerId(id)) return id;
	return customerIdHash(policy.hashKey, "user", id) || null;
}

type Obj = Record<string, unknown>;
const list = (value: unknown): Obj[] => (Array.isArray(value) ? (value as Obj[]) : []);

function scalarOf(value: unknown): unknown {
	if (!value || typeof value !== "object") return undefined;
	const v = value as Obj;
	if (typeof v.stringValue === "string") return v.stringValue;
	if (v.intValue !== undefined && v.intValue !== null) return String(v.intValue);
	return undefined;
}

/** Rewrites (or removes) the customer attributes of one attribute list in place. Returns how many were changed. */
function minimiseAttributes(owner: Obj, policy: CustomerIdentityPolicy): number {
	const attributes = owner.attributes;
	if (!Array.isArray(attributes) || !attributes.length) return 0;
	let changed = 0;
	const kept: Obj[] = [];
	for (const kv of attributes as Obj[]) {
		const key = kv?.key;
		if (key !== CUSTOMER_TENANT_ATTRIBUTE && key !== CUSTOMER_USER_ATTRIBUTE) {
			kept.push(kv);
			continue;
		}
		const raw = scalarOf(kv.value);
		const stored = key === CUSTOMER_TENANT_ATTRIBUTE ? storedTenantId(raw, policy) : storedUserId(raw, policy);
		if (stored === null) {
			changed++;
			continue;
		}
		if (stored !== raw) changed++;
		kept.push({ key, value: { stringValue: stored } });
	}
	if (changed) owner.attributes = kept;
	return changed;
}

/**
 * Applies the policy to every customer attribute in a decoded OTLP request
 * (resource, scope, span, span event and log record attributes), in place.
 * Never throws for a malformed request: what it cannot read it leaves to the
 * decoder's own checks.
 */
export function minimiseCustomerIdentity(signal: "traces" | "logs" | "metrics", request: Obj, policy: CustomerIdentityPolicy): number {
	if (signal === "metrics") return 0;
	let changed = 0;
	const resourceKey = signal === "traces" ? "resourceSpans" : "resourceLogs";
	const scopeKey = signal === "traces" ? "scopeSpans" : "scopeLogs";
	const itemKey = signal === "traces" ? "spans" : "logRecords";
	for (const resourceEntry of list(request[resourceKey])) {
		const resource = resourceEntry?.resource;
		if (resource && typeof resource === "object") changed += minimiseAttributes(resource as Obj, policy);
		for (const scope of list(resourceEntry?.[scopeKey])) {
			for (const item of list(scope?.[itemKey])) {
				changed += minimiseAttributes(item, policy);
				for (const event of list(item?.events)) changed += minimiseAttributes(event, policy);
			}
		}
	}
	return changed;
}
