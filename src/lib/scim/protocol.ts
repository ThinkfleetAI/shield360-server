// SHIELD: SCIM 2.0 (RFC 7643 / 7644) — the protocol pieces every endpoint shares.

export const SCHEMA = {
	user: "urn:ietf:params:scim:schemas:core:2.0:User",
	group: "urn:ietf:params:scim:schemas:core:2.0:Group",
	list: "urn:ietf:params:scim:api:messages:2.0:ListResponse",
	patch: "urn:ietf:params:scim:api:messages:2.0:PatchOp",
	error: "urn:ietf:params:scim:api:messages:2.0:Error",
	serviceProviderConfig: "urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig",
	resourceType: "urn:ietf:params:scim:schemas:core:2.0:ResourceType",
	schema: "urn:ietf:params:scim:schemas:core:2.0:Schema",
} as const;

export const SCIM_CONTENT_TYPE = "application/scim+json";
export const MAX_RESULTS = 200;

export type ScimErrorType = "invalidFilter" | "invalidValue" | "invalidSyntax" | "uniqueness" | "mutability" | "noTarget" | "tooMany";

export function scimJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(status === 204 ? null : JSON.stringify(body), {
		status,
		headers: { "Content-Type": SCIM_CONTENT_TYPE, "Cache-Control": "no-store", ...headers },
	});
}

export function scimError(status: number, detail: string, scimType?: ScimErrorType, headers: Record<string, string> = {}): Response {
	return scimJson({ schemas: [SCHEMA.error], status: String(status), ...(scimType ? { scimType } : {}), detail }, status, headers);
}

export function listResponse(resources: unknown[], totalResults: number, startIndex: number): Response {
	return scimJson({
		schemas: [SCHEMA.list],
		totalResults,
		startIndex,
		itemsPerPage: resources.length,
		Resources: resources,
	});
}

/** startIndex (1-based) and count, clamped. */
export function pagination(url: URL): { startIndex: number; count: number } {
	const start = Number.parseInt(url.searchParams.get("startIndex") || "1", 10);
	const count = Number.parseInt(url.searchParams.get("count") || String(MAX_RESULTS), 10);
	return {
		startIndex: Number.isFinite(start) && start >= 1 ? start : 1,
		count: Number.isFinite(count) ? Math.min(Math.max(count, 0), MAX_RESULTS) : MAX_RESULTS,
	};
}

export type EqFilter = { attribute: string; value: string };

/**
 * The one filter form identity providers send: `<attribute> eq "<value>"`.
 * Attribute names are matched case-insensitively (RFC 7643 §2.1). Returns
 * null for no filter, or "invalid" for anything else.
 */
export function parseEqFilter(raw: string | null, allowed: readonly string[]): EqFilter | null | "invalid" {
	if (raw === null || raw.trim() === "") return null;
	const match = /^\s*([A-Za-z][\w.]*)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(raw);
	if (!match) return "invalid";
	const attribute = allowed.find((a) => a.toLowerCase() === match[1].toLowerCase());
	if (!attribute) return "invalid";
	const value = match[2].replace(/\\(.)/g, "$1");
	if (value.length > 512) return "invalid";
	return { attribute, value };
}

/** SCIM booleans arrive as booleans or, from some providers (Entra), as "True"/"False". */
export function scimBoolean(value: unknown): boolean | null {
	if (typeof value === "boolean") return value;
	if (typeof value === "string") {
		if (value.toLowerCase() === "true") return true;
		if (value.toLowerCase() === "false") return false;
	}
	return null;
}

export type PatchOperation = { op: "add" | "replace" | "remove"; path: string | null; value: unknown };

/** A PatchOp body's operations, or null when the body is not one. */
export function parsePatch(body: unknown): PatchOperation[] | null {
	if (!body || typeof body !== "object") return null;
	const ops = (body as Record<string, unknown>).Operations;
	if (!Array.isArray(ops) || ops.length === 0 || ops.length > 100) return null;
	const out: PatchOperation[] = [];
	for (const raw of ops) {
		if (!raw || typeof raw !== "object") return null;
		const r = raw as Record<string, unknown>;
		const op = typeof r.op === "string" ? r.op.toLowerCase() : "";
		if (op !== "add" && op !== "replace" && op !== "remove") return null;
		if (r.path !== undefined && typeof r.path !== "string") return null;
		const path = typeof r.path === "string" && r.path.trim() ? r.path.trim() : null;
		if (op === "remove" && !path) return null;
		out.push({ op, path, value: r.value });
	}
	return out;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

export const scimString = (value: unknown, max = 256): string | null | undefined => {
	if (value === undefined) return undefined;
	if (value === null || value === "") return null;
	if (typeof value !== "string" || value.length > max) return undefined;
	return value.trim();
};

/** The discovery documents: what this server supports. */
export function serviceProviderConfig(baseUrl: string) {
	return {
		schemas: [SCHEMA.serviceProviderConfig],
		documentationUri: "https://docs.shield360.ai/shield360/scim",
		patch: { supported: true },
		bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
		filter: { supported: true, maxResults: MAX_RESULTS },
		changePassword: { supported: false },
		sort: { supported: false },
		etag: { supported: false },
		authenticationSchemes: [
			{
				type: "oauthbearertoken",
				name: "Bearer token",
				description: "The organization's SCIM token, from Organization → Security.",
				primary: true,
			},
		],
		meta: { resourceType: "ServiceProviderConfig", location: `${baseUrl}/ServiceProviderConfig` },
	};
}

export function resourceTypes(baseUrl: string) {
	return [
		{
			schemas: [SCHEMA.resourceType],
			id: "User",
			name: "User",
			endpoint: "/Users",
			schema: SCHEMA.user,
			meta: { resourceType: "ResourceType", location: `${baseUrl}/ResourceTypes/User` },
		},
		{
			schemas: [SCHEMA.resourceType],
			id: "Group",
			name: "Group",
			endpoint: "/Groups",
			schema: SCHEMA.group,
			meta: { resourceType: "ResourceType", location: `${baseUrl}/ResourceTypes/Group` },
		},
	];
}

const attr = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
	name,
	type,
	multiValued: false,
	required: false,
	caseExact: false,
	mutability: "readWrite",
	returned: "default",
	uniqueness: "none",
	...extra,
});

export function schemas(baseUrl: string) {
	return [
		{
			schemas: [SCHEMA.schema],
			id: SCHEMA.user,
			name: "User",
			description: "A person in the organization.",
			attributes: [
				attr("userName", "string", { required: true, uniqueness: "server" }),
				attr("externalId", "string", { caseExact: true }),
				attr("displayName", "string"),
				attr("active", "boolean"),
				attr("name", "complex", { subAttributes: [attr("givenName", "string"), attr("familyName", "string"), attr("formatted", "string")] }),
				attr("emails", "complex", { multiValued: true, subAttributes: [attr("value", "string"), attr("type", "string"), attr("primary", "boolean")] }),
				attr("groups", "complex", { multiValued: true, mutability: "readOnly", subAttributes: [attr("value", "string"), attr("display", "string")] }),
			],
			meta: { resourceType: "Schema", location: `${baseUrl}/Schemas/${SCHEMA.user}` },
		},
		{
			schemas: [SCHEMA.schema],
			id: SCHEMA.group,
			name: "Group",
			description: "A group; its name is matched against the organization's group-to-role mapping.",
			attributes: [
				attr("displayName", "string", { required: true, uniqueness: "server" }),
				attr("externalId", "string", { caseExact: true }),
				attr("members", "complex", { multiValued: true, subAttributes: [attr("value", "string"), attr("display", "string")] }),
			],
			meta: { resourceType: "Schema", location: `${baseUrl}/Schemas/${SCHEMA.group}` },
		},
	];
}
