// SHIELD: external firewalls — the shared model. An organization attaches the
// cloud firewalls it already runs (Cloudflare, AWS WAF, AWS security groups,
// Azure Front Door / Application Gateway WAF and NSGs, GCP Cloud Armor), says
// which environments each one protects, and Shield360 then writes, expires
// and removes its own entries there. It never edits or deletes a rule it did
// not write: every rule it writes carries the OWNED_MARK in its name or
// description, and only rules carrying it are ever planned for removal.
//
// Pure and client-safe: the settings page and the server both read it.

export const EXTERNAL_FIREWALL_PROVIDERS = [
	"cloudflare",
	"aws_waf",
	"aws_security_group",
	"azure_front_door_waf",
	"azure_app_gateway_waf",
	"azure_nsg",
	"gcp_cloud_armor",
] as const;
export type ExternalFirewallProvider = (typeof EXTERNAL_FIREWALL_PROVIDERS)[number];
export const isProvider = (v: unknown): v is ExternalFirewallProvider => typeof v === "string" && (EXTERNAL_FIREWALL_PROVIDERS as readonly string[]).includes(v);

/**
 * Providers whose client is written against the documented API and fully
 * tested with mocks, but has not yet been run against a real account: the
 * owner has to provide a test subscription first. The UI says so.
 */
export const UNVERIFIED_PROVIDERS: readonly ExternalFirewallProvider[] = ["azure_front_door_waf", "azure_app_gateway_waf", "azure_nsg", "gcp_cloud_armor"];

// ------------------------------------------------------------------ actors

/** Who a block is about. Agent identity is carried for the fan-out; no external firewall can match it. */
export const ACTOR_KINDS = ["ip", "asn", "country", "agent"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];
export type Actor = { kind: ActorKind; value: string };

export const FIREWALL_ACTIONS = ["block", "challenge"] as const;
export type FirewallAction = (typeof FIREWALL_ACTIONS)[number];

/** What a provider can enforce. Anything outside it is reported "not supported", never approximated. */
export type Capabilities = {
	actors: readonly ActorKind[];
	actions: readonly FirewallAction[];
	/** Whether a rule can be limited to URL paths. */
	paths: boolean;
};

export const CAPABILITIES: Record<ExternalFirewallProvider, Capabilities> = {
	cloudflare: { actors: ["ip", "asn", "country"], actions: ["block", "challenge"], paths: true },
	aws_waf: { actors: ["ip", "asn", "country"], actions: ["block", "challenge"], paths: true },
	// Security groups only ever allow traffic: there is no deny rule to write.
	aws_security_group: { actors: [], actions: [], paths: false },
	azure_front_door_waf: { actors: ["ip", "country"], actions: ["block"], paths: true },
	azure_app_gateway_waf: { actors: ["ip", "country"], actions: ["block"], paths: true },
	// NSGs filter by address and port, below HTTP: no paths, no challenge.
	azure_nsg: { actors: ["ip"], actions: ["block"], paths: false },
	// A challenge needs a reCAPTCHA Enterprise key on the policy; not configured by Shield360.
	gcp_cloud_armor: { actors: ["ip", "asn", "country"], actions: ["block"], paths: true },
};

/** Why an entry cannot be enforced by a provider, or null when it can. */
export type Unsupported = "actor" | "action" | "paths";
export function unsupportedBy(provider: ExternalFirewallProvider, entry: { actor: Actor; action: FirewallAction; paths: readonly string[] }): Unsupported | null {
	const caps = CAPABILITIES[provider];
	if (!caps.actors.includes(entry.actor.kind)) return "actor";
	if (!caps.actions.includes(entry.action)) return "action";
	if (entry.paths.length && !caps.paths) return "paths";
	return null;
}

// ------------------------------------------------------------------ ownership

/** Every rule Shield360 writes starts with this, in its name or its description. */
export const OWNED_MARK = "shield360";
/** Entry keys are 16 hex characters: short enough for every provider's rule-name limit. */
export const ENTRY_KEY = /^[a-f0-9]{16}$/;

// ------------------------------------------------------------------ validation

export const MAX_PATHS = 10;
export const MAX_ENVIRONMENTS = 200;
export const MAX_FIREWALLS = 50;
export const MAX_SG_IDS = 10;
export const NAME_MAX = 80;

/**
 * A URL path prefix. No quotes, backslashes, spaces or control characters, so
 * it can never break out of a provider's rule expression (Cloudflare's
 * double-quoted strings, Cloud Armor's single-quoted CEL strings).
 */
const PATH = /^\/[A-Za-z0-9._~!$&()*+,;=:@%/-]{0,255}$/;
export const isPath = (v: unknown): v is string => typeof v === "string" && PATH.test(v);

export const isCountry = (v: string) => /^[A-Z]{2}$/.test(v);
export const isAsn = (v: string) => /^[1-9][0-9]{0,9}$/.test(v) && Number(v) <= 4294967295;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isValidId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

/** Non-secret settings per provider. */
export type FirewallConfig = Record<string, string | number | string[]>;

type FieldSpec = { key: string; pattern: RegExp; required: boolean; list?: boolean; number?: [number, number]; choices?: readonly string[] };

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const AWS_REGION = /^[a-z]{2}(-gov)?-[a-z]+-[0-9]$/;
const ROLE_ARN = /^arn:aws(-us-gov|-cn)?:iam::[0-9]{12}:role\/[A-Za-z0-9+=,.@_/-]{1,512}$/;
const AZURE_NAME = /^[A-Za-z0-9][A-Za-z0-9._()-]{0,89}$/;

export const CONFIG_FIELDS: Record<ExternalFirewallProvider, FieldSpec[]> = {
	cloudflare: [{ key: "zoneId", pattern: /^[a-f0-9]{32}$/, required: true }],
	aws_waf: [
		{ key: "region", pattern: AWS_REGION, required: true },
		{ key: "roleArn", pattern: ROLE_ARN, required: true },
		{ key: "scope", pattern: /^(REGIONAL|CLOUDFRONT)$/, required: true, choices: ["REGIONAL", "CLOUDFRONT"] },
		{ key: "webAclName", pattern: /^[A-Za-z0-9_-]{1,128}$/, required: true },
		{ key: "webAclId", pattern: /^[A-Za-z0-9-]{1,128}$/, required: true },
		{ key: "priorityBase", pattern: /^[0-9]{1,6}$/, required: false, number: [0, 999999] },
	],
	aws_security_group: [
		{ key: "region", pattern: AWS_REGION, required: true },
		{ key: "roleArn", pattern: ROLE_ARN, required: true },
		{ key: "securityGroupIds", pattern: /^sg-[0-9a-f]{8,17}$/, required: true, list: true },
	],
	azure_front_door_waf: azureFields(),
	azure_app_gateway_waf: azureFields(),
	azure_nsg: azureFields(),
	gcp_cloud_armor: [
		{ key: "projectId", pattern: /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, required: true },
		{ key: "policyName", pattern: /^[a-z]([-a-z0-9]{0,61}[a-z0-9])?$/, required: true },
		{ key: "priorityBase", pattern: /^[0-9]{1,9}$/, required: false, number: [0, 2147483000] },
	],
};

function azureFields(): FieldSpec[] {
	return [
		{ key: "tenantId", pattern: UUID, required: true },
		{ key: "clientId", pattern: UUID, required: true },
		{ key: "subscriptionId", pattern: UUID, required: true },
		{ key: "resourceGroup", pattern: /^[A-Za-z0-9._()-]{1,90}$/, required: true },
		{ key: "resourceName", pattern: AZURE_NAME, required: true },
		{ key: "priorityBase", pattern: /^[0-9]{1,4}$/, required: false, number: [1, 4096] },
	];
}

/** The secret each provider needs, if any. AWS needs none: Shield360 assumes the customer's role with an external id. */
export const SECRET_FIELD: Record<ExternalFirewallProvider, "apiToken" | "clientSecret" | "serviceAccountKey" | null> = {
	cloudflare: "apiToken",
	aws_waf: null,
	aws_security_group: null,
	azure_front_door_waf: "clientSecret",
	azure_app_gateway_waf: "clientSecret",
	azure_nsg: "clientSecret",
	gcp_cloud_armor: "serviceAccountKey",
};

export const isAws = (p: ExternalFirewallProvider) => p === "aws_waf" || p === "aws_security_group";

export type FirewallInput = {
	name: string;
	provider: ExternalFirewallProvider;
	config: FirewallConfig;
	/** undefined: keep the stored secret; a string: replace it. */
	secret?: string;
	environmentIds: string[];
	enabled: boolean;
};

export type InputError = { field: string; problem: "missing" | "invalid" | "too_many" };
export type InputParse = { ok: true; value: FirewallInput } | { ok: false; error: InputError };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function secretValid(provider: ExternalFirewallProvider, secret: string): boolean {
	if (secret.length > 8192) return false;
	if (provider === "cloudflare") return /^[A-Za-z0-9_-]{20,200}$/.test(secret);
	if (provider === "gcp_cloud_armor") {
		try {
			const key = JSON.parse(secret) as Record<string, unknown>;
			return key.type === "service_account" && typeof key.client_email === "string" && typeof key.private_key === "string";
		} catch {
			return false;
		}
	}
	return secret.length >= 8 && secret.length <= 256 && !/\s/.test(secret);
}

/**
 * Checks a create or update body. `existing` is the stored firewall on an
 * update: the provider cannot change, and the secret may be left out to keep
 * the stored one.
 */
export function parseFirewallInput(body: unknown, existing?: { provider: ExternalFirewallProvider; hasSecret: boolean }): InputParse {
	if (!isObject(body)) return { ok: false, error: { field: "body", problem: "invalid" } };
	const provider = existing?.provider ?? body.provider;
	if (!isProvider(provider)) return { ok: false, error: { field: "provider", problem: "invalid" } };
	if (existing && body.provider !== undefined && body.provider !== existing.provider) return { ok: false, error: { field: "provider", problem: "invalid" } };
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name) return { ok: false, error: { field: "name", problem: "missing" } };
	if (name.length > NAME_MAX || /[\u0000-\u001f<>]/.test(name)) return { ok: false, error: { field: "name", problem: "invalid" } };

	const rawConfig = isObject(body.config) ? body.config : {};
	const config: FirewallConfig = {};
	for (const field of CONFIG_FIELDS[provider]) {
		const raw = rawConfig[field.key];
		if (field.list) {
			const list = Array.isArray(raw) ? raw : [];
			if (!list.length) {
				if (field.required) return { ok: false, error: { field: field.key, problem: "missing" } };
				continue;
			}
			if (list.length > MAX_SG_IDS) return { ok: false, error: { field: field.key, problem: "too_many" } };
			if (!list.every((v) => typeof v === "string" && field.pattern.test(v.trim()))) return { ok: false, error: { field: field.key, problem: "invalid" } };
			config[field.key] = Array.from(new Set(list.map((v) => String(v).trim())));
			continue;
		}
		const value = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
		if (!value) {
			if (field.required) return { ok: false, error: { field: field.key, problem: "missing" } };
			continue;
		}
		if (!field.pattern.test(value)) return { ok: false, error: { field: field.key, problem: "invalid" } };
		if (field.number) {
			const n = Number(value);
			if (!Number.isInteger(n) || n < field.number[0] || n > field.number[1]) return { ok: false, error: { field: field.key, problem: "invalid" } };
			config[field.key] = n;
		} else config[field.key] = value;
	}
	// CloudFront web ACLs live in us-east-1 whatever region is typed.
	if (provider === "aws_waf" && config.scope === "CLOUDFRONT") config.region = "us-east-1";

	const secretField = SECRET_FIELD[provider];
	let secret: string | undefined;
	if (secretField) {
		const raw = body.secret;
		if (typeof raw === "string" && raw.trim()) {
			secret = raw.trim();
			if (!secretValid(provider, secret)) return { ok: false, error: { field: secretField, problem: "invalid" } };
		} else if (!existing?.hasSecret) return { ok: false, error: { field: secretField, problem: "missing" } };
	}

	const envs = body.environmentIds === undefined ? [] : body.environmentIds;
	if (!Array.isArray(envs)) return { ok: false, error: { field: "environmentIds", problem: "invalid" } };
	if (envs.length > MAX_ENVIRONMENTS) return { ok: false, error: { field: "environmentIds", problem: "too_many" } };
	if (!envs.every(isValidId)) return { ok: false, error: { field: "environmentIds", problem: "invalid" } };
	const enabled = body.enabled === undefined ? true : body.enabled === true;
	return { ok: true, value: { name, provider, config, secret, environmentIds: Array.from(new Set(envs as string[])), enabled } };
}

// ------------------------------------------------------------------ status

/** Plain-sentence problems, each with one next action (messages EXTFW_ISSUE_*). */
export const ISSUE_CODES = [
	"auth_failed",
	"forbidden",
	"not_found",
	"rate_limited",
	"quota",
	"rejected",
	"unavailable",
	"conflict",
	"misconfigured",
	"never_tested",
	"no_environments",
	"entries_failing",
	"unverified",
	"disabled",
] as const;
export type IssueCode = (typeof ISSUE_CODES)[number];
export const isIssueCode = (v: unknown): v is IssueCode => typeof v === "string" && (ISSUE_CODES as readonly string[]).includes(v);

export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const ISSUE_SEVERITY: Record<IssueCode, Severity> = {
	auth_failed: "critical",
	forbidden: "critical",
	not_found: "high",
	entries_failing: "high",
	quota: "high",
	misconfigured: "high",
	rejected: "medium",
	conflict: "medium",
	rate_limited: "medium",
	unavailable: "medium",
	no_environments: "medium",
	never_tested: "low",
	unverified: "info",
	disabled: "info",
};

export type FirewallStatus = "ok" | "error" | "unchecked";

export const ENTRY_STATUSES = ["pending", "applied", "failed", "removing", "removed", "unsupported"] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];

export type EnvironmentRef = { id: string; name: string; projectId: string; projectName: string };

export type ExternalFirewallView = {
	id: string;
	name: string;
	provider: ExternalFirewallProvider;
	config: FirewallConfig;
	hasSecret: boolean;
	/** AWS: the external id the customer's trust policy must require. Not a secret. */
	externalId: string | null;
	environments: EnvironmentRef[];
	enabled: boolean;
	status: FirewallStatus;
	lastError: IssueCode | null;
	lastErrorDetail: string | null;
	lastCheckedAt: string | null;
	lastSyncedAt: string | null;
	managed: { applied: number; pending: number; failed: number };
	unverified: boolean;
};

export type Issue = { firewallId: string; firewallName: string; code: IssueCode; severity: Severity; detail: string | null };

/** Every problem across the attached firewalls, most severe first. */
export function issuesFor(views: ExternalFirewallView[]): Issue[] {
	const out: Issue[] = [];
	for (const v of views) {
		const add = (code: IssueCode, detail: string | null = null) => out.push({ firewallId: v.id, firewallName: v.name, code, severity: ISSUE_SEVERITY[code], detail });
		if (!v.enabled) {
			add("disabled");
			continue;
		}
		if (v.lastError) add(v.lastError, v.lastErrorDetail);
		else if (v.status === "unchecked") add("never_tested");
		if (!v.environments.length) add("no_environments");
		if (v.managed.failed) add("entries_failing", String(v.managed.failed));
		if (v.unverified) add("unverified");
	}
	const rank = (s: Severity) => SEVERITIES.indexOf(s);
	return out.sort((a, b) => rank(a.severity) - rank(b.severity) || a.firewallName.localeCompare(b.firewallName));
}

/** A remote rule as read from the provider; `owned` rules carry the OWNED_MARK. */
export type RemoteRuleView = {
	ref: string;
	name: string;
	owned: boolean;
	key: string | null;
	action: string;
	summary: string;
};
