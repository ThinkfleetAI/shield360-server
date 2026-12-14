import type { PortalEntitlement } from "@prisma/client";
import { entitlementStatus } from "@/lib/portal/entitlement";
import type { RegistryLogin, RegistryLoginState, Release, ReleaseList, ReleaseVariant } from "@/lib/portal/types";

// SHIELD: customer portal — the self-hosted images (private ECR) and the
// registry login a customer gets for them.
//
// Every AWS call is made with credentials from STS AssumeRole into a
// dedicated pull-only role (SHIELD360_PORTAL_REGISTRY_ROLE_ARN), never with
// the app's own identity: an ECR authorization token carries the permissions
// of whoever asked for it, and the app's role can do far more than pull. The
// role allows ecr:GetAuthorizationToken and pull/describe on the one
// repository (tools/portal/README.md). Unset role ⇒ "not configured".
//
// The release list is cached for five minutes. When AWS cannot be reached the
// portal shows its docs-only state instead.

type Env = Record<string, string | undefined>;

export const REGISTRY = "123456789012.dkr.ecr.us-east-2.amazonaws.com";
export const REPOSITORY = "shield360-selfhosted";
export const REGISTRY_REGION = "us-east-2";
const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_\/-]{1,512}$/;
const LIST_TTL_MS = 5 * 60 * 1000;
/**
 * The STS session length: 3600 s, the most role chaining (IRSA role → pull
 * role) allows. ECR documents its token as valid for 12 hours, but a token
 * made with temporary credentials ends with them, so the customer is shown
 * the earlier of the two.
 */
const SESSION_SECONDS = 3600;

export function registryRoleArn(env: Env = process.env): string | null {
	const arn = (env.SHIELD360_PORTAL_REGISTRY_ROLE_ARN || "").trim();
	return ROLE_ARN.test(arn) ? arn : null;
}

/** Whether this customer may get a registry login now, and if not, why. */
export function registryLoginState(entitlement: Pick<PortalEntitlement, "startsAt" | "endsAt" | "supersededAt" | "registryAccess"> | null, env: Env = process.env): RegistryLoginState {
	if (!entitlement || entitlementStatus(entitlement) !== "active") return "no_entitlement";
	if (!entitlement.registryAccess) return "no_registry_access";
	if (!registryRoleArn(env)) return "not_configured";
	return "available";
}

type Credentials = { accessKeyId: string; secretAccessKey: string; sessionToken: string; expiration?: Date };

async function assumePullRole(roleArn: string, sessionName: string): Promise<Credentials> {
	const { STSClient, AssumeRoleCommand } = await import("@aws-sdk/client-sts");
	const sts = new STSClient({ region: REGISTRY_REGION });
	const answer = await sts.send(
		new AssumeRoleCommand({ RoleArn: roleArn, RoleSessionName: sessionName.replace(/[^A-Za-z0-9+=,.@_-]/g, "-").slice(0, 64), DurationSeconds: SESSION_SECONDS })
	);
	const c = answer.Credentials;
	if (!c?.AccessKeyId || !c.SecretAccessKey || !c.SessionToken) throw new Error("AssumeRole returned no credentials");
	return { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken, expiration: c.Expiration };
}

async function ecrClient(credentials: Credentials) {
	const ecr = await import("@aws-sdk/client-ecr");
	const { accessKeyId, secretAccessKey, sessionToken } = credentials;
	return { ecr, client: new ecr.ECRClient({ region: REGISTRY_REGION, credentials: { accessKeyId, secretAccessKey, sessionToken } }) };
}

// ------------------------------------------------------------------ releases

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const MINOR = /^(\d+)\.(\d+)$/;

type ImageDetail = { imageTags?: string[]; imagePushedAt?: Date; imageSizeInBytes?: number };

function compareVersions(a: string, b: string): number {
	const pa = a.split(".").map(Number);
	const pb = b.split(".").map(Number);
	for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pb[i] - pa[i];
	return 0;
}

/** Image details to releases, newest first: X.Y.Z (platform) and X.Y.Z-allinone, with the moving tags on them. */
export function releasesFromImages(images: ImageDetail[]): Release[] {
	const releases = new Map<string, Release>();
	const variantOf = (image: ImageDetail, tag: string): ReleaseVariant => ({
		tag,
		pushedAt: image.imagePushedAt ? new Date(image.imagePushedAt).toISOString() : null,
		sizeBytes: typeof image.imageSizeInBytes === "number" ? image.imageSizeInBytes : null,
	});
	const release = (version: string) => {
		let found = releases.get(version);
		if (!found) {
			found = { version, platform: null, allInOne: null, aliases: [] };
			releases.set(version, found);
		}
		return found;
	};
	for (const image of images) {
		const tags = image.imageTags || [];
		for (const tag of tags) {
			const allInOne = tag.endsWith("-allinone");
			const base = allInOne ? tag.slice(0, -"-allinone".length) : tag;
			if (!VERSION.test(base)) continue;
			const entry = release(base);
			if (allInOne) entry.allInOne = variantOf(image, tag);
			else entry.platform = variantOf(image, tag);
			for (const other of tags) {
				const otherBase = other.endsWith("-allinone") ? other.slice(0, -"-allinone".length) : other;
				if ((MINOR.test(otherBase) || otherBase === "stable") && !entry.aliases.includes(otherBase)) entry.aliases.push(otherBase);
			}
		}
	}
	return Array.from(releases.values())
		.sort((a, b) => compareVersions(a.version, b.version))
		.slice(0, 50);
}

let cache: { at: number; releases: Release[] } | null = null;

/** For tests. */
export function resetRegistryCache() {
	cache = null;
}

async function describeAll(credentials: Credentials): Promise<ImageDetail[]> {
	const { ecr, client } = await ecrClient(credentials);
	const images: ImageDetail[] = [];
	let nextToken: string | undefined;
	for (let page = 0; page < 10; page += 1) {
		const answer = await client.send(new ecr.DescribeImagesCommand({ repositoryName: REPOSITORY, filter: { tagStatus: "TAGGED" }, maxResults: 1000, nextToken }));
		images.push(...((answer.imageDetails || []) as ImageDetail[]));
		nextToken = answer.nextToken;
		if (!nextToken) break;
	}
	return images;
}

/** The releases a customer may download, or the docs-only state. */
export async function listReleases(loginState: RegistryLoginState, env: Env = process.env, now = Date.now()): Promise<ReleaseList> {
	const roleArn = registryRoleArn(env);
	if (cache && now - cache.at < LIST_TTL_MS) {
		return { state: "ready", registry: REGISTRY, repository: REPOSITORY, releases: cache.releases, registryLogin: loginState };
	}
	if (!roleArn) return { state: "unavailable", registry: REGISTRY, repository: REPOSITORY, registryLogin: loginState };
	try {
		const credentials = await assumePullRole(roleArn, "shield360-portal-releases");
		const releases = releasesFromImages(await describeAll(credentials));
		cache = { at: now, releases };
		return { state: "ready", registry: REGISTRY, repository: REPOSITORY, releases, registryLogin: loginState };
	} catch (error) {
		console.error(`Portal release list unavailable: ${error instanceof Error ? error.name : "error"}`);
		return { state: "unavailable", registry: REGISTRY, repository: REPOSITORY, registryLogin: loginState };
	}
}

// --------------------------------------------------------------------- login

export class RegistryUnavailableError extends Error {}

/**
 * A docker login for the registry, valid until the earlier of ECR's token
 * expiry and the pull role's session (about an hour). The caller has
 * already checked registryLoginState(...) === "available". The password is
 * returned to the customer once and never logged or audited.
 */
export async function registryLogin(customerSlug: string, env: Env = process.env): Promise<RegistryLogin> {
	const roleArn = registryRoleArn(env);
	if (!roleArn) throw new RegistryUnavailableError("not configured");
	let credentials: Credentials;
	try {
		credentials = await assumePullRole(roleArn, `shield360-portal-${customerSlug}`);
	} catch {
		throw new RegistryUnavailableError("assume role failed");
	}
	try {
		const { ecr, client } = await ecrClient(credentials);
		const answer = await client.send(new ecr.GetAuthorizationTokenCommand({}));
		const data = answer.authorizationData?.[0];
		if (!data?.authorizationToken) throw new Error("no token");
		const decoded = Buffer.from(data.authorizationToken, "base64").toString("utf8");
		const separator = decoded.indexOf(":");
		if (separator < 1) throw new Error("unreadable token");
		const username = decoded.slice(0, separator);
		const password = decoded.slice(separator + 1);
		// ECR reports 12 hours, but a token made with temporary credentials stops
		// working when they expire (about an hour here): show the earlier.
		const ecrEnd = data.expiresAt ? new Date(data.expiresAt).getTime() : Date.now() + 12 * 60 * 60 * 1000;
		const sessionEnd = credentials.expiration ? new Date(credentials.expiration).getTime() : Number.POSITIVE_INFINITY;
		const expiresAt = new Date(Math.min(ecrEnd, sessionEnd)).toISOString();
		return {
			registry: REGISTRY,
			username,
			password,
			expiresAt,
			// Read from stdin so the password is not an argument other processes can see.
			command: `printf '%s' '${password}' | docker login --username ${username} --password-stdin ${REGISTRY}`,
		};
	} catch {
		throw new RegistryUnavailableError("token failed");
	}
}
