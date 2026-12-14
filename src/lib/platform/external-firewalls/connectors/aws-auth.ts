import { ProviderError, sanitizeDetail } from "../http";
import type { AwsCredentials } from "../sigv4";

// SHIELD: external firewalls — Shield360 reaches a customer's AWS account
// only by assuming the role the customer created for it, with the external
// id Shield360 generated for that firewall (the confused-deputy guard). The
// role's own policy limits what Shield360 may do there. Shield360's own
// identity comes from the default chain (the pod's IAM role); nothing here
// creates or changes IAM.

export type AwsRoleTarget = { roleArn: string; externalId: string; region: string; sessionName: string };
export type AssumeRole = (target: AwsRoleTarget) => Promise<AwsCredentials>;

const cache = new Map<string, { at: number; credentials: AwsCredentials }>();
const CACHE_MS = 10 * 60_000;

export function resetAwsCredentialCache() {
	cache.clear();
}

export const liveAssumeRole: AssumeRole = async (target) => {
	const cacheKey = `${target.roleArn}|${target.externalId}|${target.region}`;
	const hit = cache.get(cacheKey);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.credentials;
	const { fromTemporaryCredentials } = await import("@aws-sdk/credential-providers");
	try {
		const provider = fromTemporaryCredentials({
			params: { RoleArn: target.roleArn, ExternalId: target.externalId, RoleSessionName: target.sessionName.slice(0, 64), DurationSeconds: 900 },
			clientConfig: { region: target.region },
		});
		const c = await provider();
		const credentials = { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, sessionToken: c.sessionToken };
		cache.set(cacheKey, { at: Date.now(), credentials });
		return credentials;
	} catch (error) {
		throw assumeRoleError(error);
	}
};

/** STS refusals in words the settings page can explain; never the SDK's message (it can quote the ARN and caller). */
export function assumeRoleError(error: unknown): ProviderError {
	const name = (error as { name?: string; Code?: string })?.name || (error as { Code?: string })?.Code || "";
	if (/AccessDenied|InvalidIdentityToken|NotAuthorized/i.test(name)) return new ProviderError("forbidden", false, sanitizeDetail(`sts ${name}`));
	if (/ExpiredToken|InvalidClientTokenId|SignatureDoesNotMatch|CredentialsProviderError/i.test(name)) return new ProviderError("auth_failed", false, sanitizeDetail(`sts ${name}`));
	if (/Throttl/i.test(name)) return new ProviderError("rate_limited", true, "sts throttled");
	return new ProviderError("unavailable", true, sanitizeDetail(`sts ${name || "error"}`));
}
