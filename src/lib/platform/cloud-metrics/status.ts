import { DEFAULT_SYNC_MINUTES, listOf, selectedServices, type Cloud } from "./catalog";
import { awsPermissionPolicy, awsTrustPolicy } from "./setup";

// SHIELD: cloud metrics — what the Cloud page says about a connection: its
// health, when it pulls next, whose metrics it reads, and, for each problem
// the last pull reported, the fix (the permission or setting missing, with
// the exact policy or command). Reads a connection's public view only. Pure
// and client-safe.

/** The fields of a connection (crud.ts ConnectionView) these helpers read. */
export type ConnectionLike = {
	cloud: Cloud;
	enabled: boolean;
	settings: Record<string, string>;
	lastPull: Record<string, unknown> | null;
};

export type LastPull = {
	at: string | null;
	ok: boolean;
	message: string;
	points: number | null;
	resources: number | null;
	byService: Record<string, number> | null;
	errors: string[];
	overAllowance: boolean;
	truncated: boolean;
};

export function lastPullOf(c: Pick<ConnectionLike, "lastPull">): LastPull | null {
	const p = c.lastPull;
	if (!p || typeof p !== "object") return null;
	const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
	const byService = p.byService && typeof p.byService === "object" && !Array.isArray(p.byService) ? (p.byService as Record<string, number>) : null;
	return {
		at: typeof p.at === "string" ? p.at : null,
		ok: p.ok !== false,
		message: typeof p.message === "string" ? p.message : "",
		points: num(p.points),
		resources: num(p.resources),
		byService,
		errors: Array.isArray(p.errors) ? p.errors.filter((e): e is string => typeof e === "string") : [],
		overAllowance: p.overAllowance === true,
		truncated: p.truncated === true,
	};
}

/**
 * setup: an AWS connection without its role yet; paused; waiting: on, never
 * pulled; error: the last pull failed; warning: it read something but parts
 * failed; healthy.
 */
export type Health = "setup" | "paused" | "waiting" | "error" | "warning" | "healthy";

export const needsRole = (c: Pick<ConnectionLike, "cloud" | "settings">) => c.cloud === "aws" && !c.settings.roleArn;

export function healthOf(c: ConnectionLike): Health {
	if (needsRole(c)) return "setup";
	if (!c.enabled) return "paused";
	const pull = lastPullOf(c);
	if (!pull) return "waiting";
	if (!pull.ok) return "error";
	return pull.errors.length ? "warning" : "healthy";
}

export const syncMinutesOf = (c: Pick<ConnectionLike, "settings">) => Number(c.settings.syncMinutes) || DEFAULT_SYNC_MINUTES;

/** When the scheduler pulls next (a failed pull is retried within the hour); null when off or never pulled. */
export function nextPullAt(c: ConnectionLike): number | null {
	const pull = lastPullOf(c);
	if (!c.enabled || !pull?.at) return null;
	const at = Date.parse(pull.at);
	if (!Number.isFinite(at)) return null;
	const minutes = syncMinutesOf(c);
	return at + (pull.ok ? minutes : Math.min(60, minutes)) * 60_000;
}

/** Whole minutes from `from` to `to` (negative in the past). */
export const minutesBetween = (from: number, to: number) => Math.round((to - from) / 60_000);

/** The services a connection reads, in the catalog's order (its defaults when none were chosen). */
export const servicesOf = (c: Pick<ConnectionLike, "cloud" | "settings">): string[] => selectedServices(c.cloud, c.settings.services).map((s) => s.id);

/** Where a connection reads: AWS regions, Azure subscriptions, Google Cloud projects. */
export const placesOf = (c: Pick<ConnectionLike, "cloud" | "settings">): string[] =>
	listOf(c.cloud === "aws" ? c.settings.regions : c.cloud === "azure" ? c.settings.subscriptions : c.settings.projects);

/** The AWS account a role ARN belongs to. */
export const awsAccountOf = (roleArn: string | undefined) => /^arn:aws:iam::(\d{12}):role\//.exec(roleArn || "")?.[1] || "";
export const roleNameOf = (roleArn: string | undefined) => /:role\/(?:.*\/)?([\w+=,.@-]+)$/.exec(roleArn || "")?.[1] || "";

/**
 * The `account` label values this connection writes, to keep its charts to
 * its own data: the AWS account, the Google Cloud projects. Azure's
 * subscription ids keep the case of the resource id, so Azure is not filtered.
 */
export function accountsOf(c: Pick<ConnectionLike, "cloud" | "settings">): string[] {
	if (c.cloud === "aws") return awsAccountOf(c.settings.roleArn) ? [awsAccountOf(c.settings.roleArn)] : [];
	if (c.cloud === "gcp") return listOf(c.settings.projects);
	return [];
}

export type FixKind =
	| "aws_permission"
	| "aws_assume_role"
	| "aws_container_insights"
	| "aws_s3_request_metrics"
	| "azure_permission"
	| "azure_credentials"
	| "gcp_permission"
	| "gcp_credentials"
	| "throttled"
	| "allowance"
	| "no_database"
	| "other";

export type Fix = {
	kind: FixKind;
	/** Services and regions it was seen in ("ec2 (us-east-1)"). */
	where: string[];
	/** The missing permission (cloudwatch:GetMetricData), when the cloud said. */
	action: string | null;
	/** The cloud's own words, already scrubbed of secrets by the puller. */
	detail: string;
	/** The exact policy or command that fixes it. */
	code: { language: "json" | "bash"; text: string } | null;
};

const AWS_DENIED = /AccessDenied|not authorized to perform|UnauthorizedOperation|UnrecognizedClientException|InvalidClientTokenId/i;

function awsActionOf(text: string): string | null {
	const named = /perform:?\s*([a-z0-9-]+:[A-Za-z]+)/.exec(text)?.[1];
	if (named) return named;
	if (/GetMetricData/.test(text)) return "cloudwatch:GetMetricData";
	if (/ListMetrics/.test(text)) return "cloudwatch:ListMetrics";
	if (/GetResources/.test(text)) return "tag:GetResources";
	return null;
}

/** "ec2 (us-east-1): reason" → where and reason. */
function splitWhere(line: string): { where: string | null; reason: string } {
	const match = /^([a-z0-9]+(?: \([^)]*\))?): (.*)$/s.exec(line);
	return match ? { where: match[1], reason: match[2] } : { where: null, reason: line };
}

export type FixContext = { principalArn?: string | null };

function fixOf(cloud: Cloud, c: Pick<ConnectionLike, "settings">, reason: string, ctx: FixContext): Omit<Fix, "where" | "detail"> {
	if (/telemetry allowance/i.test(reason)) return { kind: "allowance", action: null, code: null };
	if (/^No database in /.test(reason)) return { kind: "no_database", action: null, code: null };
	if (/Throttl|Rate exceeded|TooManyRequests|\b429\b|RESOURCE_EXHAUSTED/i.test(reason)) return { kind: "throttled", action: null, code: null };
	if (cloud === "aws") {
		if (/^Assuming .* failed/i.test(reason) || /sts:AssumeRole/i.test(reason)) {
			const externalId = c.settings.externalId || "";
			return { kind: "aws_assume_role", action: "sts:AssumeRole", code: ctx.principalArn && externalId ? { language: "json", text: awsTrustPolicy(ctx.principalArn, externalId) } : null };
		}
		if (AWS_DENIED.test(reason)) {
			const role = roleNameOf(c.settings.roleArn) || "Shield360CloudMetrics";
			return {
				kind: "aws_permission",
				action: awsActionOf(reason),
				code: { language: "bash", text: `cat > permissions.json <<'EOF'\n${awsPermissionPolicy()}\nEOF\naws iam put-role-policy --role-name ${role} --policy-name Shield360CloudMetricsRead --policy-document file://permissions.json` },
			};
		}
	}
	if (cloud === "azure") {
		if (/AADSTS|invalid_client|unauthorized_client|invalid_request/i.test(reason)) return { kind: "azure_credentials", action: null, code: null };
		if (/AuthorizationFailed|does not have authorization|\b403\b|Forbidden/i.test(reason)) {
			const subs = listOf(c.settings.subscriptions);
			const scopes = (subs.length ? subs : ["<subscription-id>"]).map((s) => `/subscriptions/${s}`).join(" ");
			return { kind: "azure_permission", action: "Monitoring Reader", code: { language: "bash", text: `az role assignment create --assignee ${c.settings.clientId || "<client-id>"} --role "Monitoring Reader" --scope ${scopes}` } };
		}
	}
	if (cloud === "gcp") {
		if (/invalid_grant|invalid_client|account not found|Invalid JWT/i.test(reason)) return { kind: "gcp_credentials", action: null, code: null };
		if (/PERMISSION_DENIED|\b403\b|Forbidden/i.test(reason)) {
			const projects = listOf(c.settings.projects);
			const text = (projects.length ? projects : ["<project-id>"])
				.map((p) => `gcloud projects add-iam-policy-binding ${p} --member serviceAccount:<service-account-email> --role roles/monitoring.viewer`)
				.join("\n");
			return { kind: "gcp_permission", action: "roles/monitoring.viewer", code: { language: "bash", text } };
		}
	}
	return { kind: "other", action: null, code: null };
}

/** The problems a connection's last pull reported, one per cause, each with its fix. */
export function fixesOf(c: ConnectionLike, ctx: FixContext = {}): Fix[] {
	const pull = lastPullOf(c);
	if (!pull) return [];
	const lines = [...pull.errors];
	if (!pull.ok && pull.message && !lines.includes(pull.message)) lines.unshift(pull.message);
	if (pull.overAllowance && !lines.some((l) => /allowance/i.test(l))) lines.unshift(pull.message || "telemetry allowance");
	const fixes = new Map<string, Fix>();
	for (const line of lines) {
		const { where, reason } = splitWhere(line);
		const fix = fixOf(c.cloud, c, reason, ctx);
		const key = `${fix.kind}|${fix.action || ""}|${fix.kind === "other" ? reason : ""}`;
		const seen = fixes.get(key);
		if (seen) {
			if (where && !seen.where.includes(where)) seen.where.push(where);
		} else fixes.set(key, { ...fix, where: where ? [where] : [], detail: reason });
	}
	// Opt-in services: read fine, but nothing turned on to read.
	if (pull.ok && pull.byService && c.cloud === "aws") {
		const read = servicesOf(c);
		if (read.includes("eks") && pull.byService.eks === 0) fixes.set("eks", { kind: "aws_container_insights", where: ["eks"], action: null, detail: "", code: { language: "bash", text: CONTAINER_INSIGHTS_COMMAND } });
		if (read.includes("s3") && pull.byService.s3 === 0) fixes.set("s3", { kind: "aws_s3_request_metrics", where: ["s3"], action: null, detail: "", code: { language: "bash", text: S3_REQUEST_METRICS_COMMAND } });
	}
	return Array.from(fixes.values());
}

export const CONTAINER_INSIGHTS_COMMAND = [
	"aws eks create-addon --cluster-name <cluster> --addon-name amazon-cloudwatch-observability",
	"aws iam attach-role-policy --role-name <node-role> --policy-arn arn:aws:iam::aws:policy/CloudWatchAgentServerPolicy",
].join("\n");

export const S3_REQUEST_METRICS_COMMAND = "aws s3api put-bucket-metrics-configuration --bucket <bucket> --id EntireBucket --metrics-configuration Id=EntireBucket";

/** A service whose last pull found no resources with data: none at all, or (S3, EKS) none with metrics turned on. */
export function serviceIsEmpty(c: ConnectionLike, serviceId: string): boolean {
	const pull = lastPullOf(c);
	return !!pull?.ok && !!pull.byService && pull.byService[serviceId] === 0;
}
