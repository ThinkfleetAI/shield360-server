import { readFile } from "fs/promises";
import {
	safeFetch,
	selfHostedNetworkOptions,
} from "@/lib/platform/connectors/datasource/http/safe-fetch";
import {
	ExternalSecretError,
	type ExternalProvider,
	type ExternalSecretProvider,
	type SecretReference,
	type StoreConfig,
} from "./types";

// How each store is reached.
//
// Credentials, in every case, prefer the workload's own identity — the pod's
// IAM role, managed identity, workload identity, Kubernetes service account —
// so that in the usual deployment no long-lived key for the customer's store
// is held by Shield360 at all. Explicit credentials are the fallback, for
// stores the workload has no identity with.
//
// The SDKs are loaded on first use: most installs configure one provider or
// none, and the rest should cost nothing.

const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/** A JSON secret's one field, or the whole value. */
export function pickField(raw: string, field: string | undefined): string {
	if (!field) return raw;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new ExternalSecretError(`The secret is not JSON, so it has no field "${field}".`);
	}
	const value = (parsed as Record<string, unknown> | null)?.[field];
	if (value === undefined || value === null) {
		throw new ExternalSecretError(`The secret has no field "${field}".`);
	}
	return typeof value === "string" ? value : JSON.stringify(value);
}

// ---------------------------------------------------------------- AWS

/**
 * AWS Secrets Manager.
 *
 * settings: region; roleArn + externalId to assume a role in the customer's
 * account (the usual SaaS arrangement — the customer grants a role, never a
 * key); credentials: accessKeyId + secretAccessKey (+ sessionToken) only when
 * there is no role to use.
 */
const aws: ExternalSecretProvider = {
	async fetch(store, ref) {
		const region = str(store.settings.region);
		if (!region) throw new ExternalSecretError("Set the AWS region on this store.");
		const { SecretsManagerClient, GetSecretValueCommand } = await import("@aws-sdk/client-secrets-manager");

		let credentials;
		const accessKeyId = str(store.credentials.accessKeyId);
		const secretAccessKey = str(store.credentials.secretAccessKey);
		if (accessKeyId && secretAccessKey) {
			credentials = { accessKeyId, secretAccessKey, sessionToken: str(store.credentials.sessionToken) };
		}
		const roleArn = str(store.settings.roleArn);
		if (roleArn) {
			const { fromTemporaryCredentials } = await import("@aws-sdk/credential-providers");
			credentials = fromTemporaryCredentials({
				masterCredentials: credentials,
				params: {
					RoleArn: roleArn,
					RoleSessionName: "shield360-vault",
					...(str(store.settings.externalId) ? { ExternalId: str(store.settings.externalId) } : {}),
				},
				clientConfig: { region },
			});
		}

		const client = new SecretsManagerClient({ region, ...(credentials ? { credentials } : {}) });
		try {
			const out = await client.send(
				new GetSecretValueCommand({
					SecretId: ref.name,
					...(ref.version ? { VersionId: ref.version } : {}),
				})
			);
			if (typeof out.SecretString === "string") return out.SecretString;
			if (out.SecretBinary) return Buffer.from(out.SecretBinary).toString("utf8");
			throw new ExternalSecretError("The AWS secret has no value.");
		} catch (error) {
			if (error instanceof ExternalSecretError) throw error;
			throw new ExternalSecretError(`AWS Secrets Manager: ${(error as Error).name || "request failed"}`);
		} finally {
			client.destroy();
		}
	},
};

// ---------------------------------------------------------------- HashiCorp

const K8S_TOKEN_PATH = "/var/run/secrets/kubernetes.io/serviceaccount/token";
const vaultTokens = new Map<string, { token: string; expires: number }>();

/**
 * HashiCorp Vault, KV version 2.
 *
 * settings: address, mount (default "secret"), namespace, authMethod
 * ("token" | "kubernetes"), kubernetesRole, kubernetesMount; credentials:
 * token, for token auth.
 */
const hashicorp: ExternalSecretProvider = {
	async fetch(store, ref) {
		const address = str(store.settings.address);
		if (!address) throw new ExternalSecretError("Set the Vault address on this store.");
		const network = selfHostedNetworkOptions(store.settings);
		const namespace = str(store.settings.namespace);
		const base = address.replace(/\/+$/, "");
		const headersFor = (token: string) => ({
			"X-Vault-Token": token,
			...(namespace ? { "X-Vault-Namespace": namespace } : {}),
		});

		const token = await vaultToken(store, base, network, namespace);
		const mount = (str(store.settings.mount) || "secret").replace(/^\/+|\/+$/g, "");
		const path = ref.name.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
		const version = ref.version ? `?version=${encodeURIComponent(ref.version)}` : "";
		let body: { data?: { data?: Record<string, unknown> } };
		try {
			body = await safeFetch(`${base}/v1/${encodeURIComponent(mount)}/data/${path}${version}`, {
				headers: headersFor(token),
				timeoutMs: 10_000,
				allowHttp: network.allowHttp,
				allowPrivateNetwork: network.allowPrivateNetwork,
				redactValues: [token],
			});
		} catch (error) {
			throw new ExternalSecretError(`HashiCorp Vault: ${(error as Error).message}`);
		}
		const data = body?.data?.data;
		if (!data || typeof data !== "object") throw new ExternalSecretError("The Vault secret has no data.");
		if (ref.field) return pickField(JSON.stringify(data), ref.field);
		// A single-value secret reads as that value, not as a one-key object.
		const keys = Object.keys(data);
		if (keys.length === 1 && typeof data[keys[0]] === "string") return data[keys[0]] as string;
		return JSON.stringify(data);
	},
};

async function vaultToken(
	store: StoreConfig,
	base: string,
	network: ReturnType<typeof selfHostedNetworkOptions>,
	namespace: string | undefined
): Promise<string> {
	if ((str(store.settings.authMethod) || "token") === "token") {
		const token = str(store.credentials.token);
		if (!token) throw new ExternalSecretError("Add a Vault token to this store, or use Kubernetes auth.");
		return token;
	}

	const cached = vaultTokens.get(store.id);
	if (cached && cached.expires > Date.now()) return cached.token;
	const role = str(store.settings.kubernetesRole);
	if (!role) throw new ExternalSecretError("Set the Vault Kubernetes role on this store.");
	let jwt: string;
	try {
		jwt = (await readFile(K8S_TOKEN_PATH, "utf8")).trim();
	} catch {
		throw new ExternalSecretError("No Kubernetes service account token here; use token auth instead.");
	}
	const mount = (str(store.settings.kubernetesMount) || "kubernetes").replace(/^\/+|\/+$/g, "");
	let login: { auth?: { client_token?: string; lease_duration?: number } };
	try {
		login = await safeFetch(`${base}/v1/auth/${encodeURIComponent(mount)}/login`, {
			method: "POST",
			headers: { "Content-Type": "application/json", ...(namespace ? { "X-Vault-Namespace": namespace } : {}) },
			body: JSON.stringify({ role, jwt }),
			timeoutMs: 10_000,
			allowHttp: network.allowHttp,
			allowPrivateNetwork: network.allowPrivateNetwork,
			redactValues: [jwt],
		});
	} catch (error) {
		throw new ExternalSecretError(`HashiCorp Vault login: ${(error as Error).message}`);
	}
	const token = login?.auth?.client_token;
	if (!token) throw new ExternalSecretError("HashiCorp Vault login returned no token.");
	// Renew well before the lease runs out.
	const leaseMs = Math.max(60, Number(login.auth?.lease_duration) || 300) * 1000;
	vaultTokens.set(store.id, { token, expires: Date.now() + leaseMs * 0.8 });
	return token;
}

// ---------------------------------------------------------------- Azure

/**
 * Azure Key Vault.
 *
 * settings: vaultUrl (https://<name>.vault.azure.net); credentials: tenantId,
 * clientId, clientSecret for a service principal. Without them the managed or
 * workload identity is used.
 */
const azure: ExternalSecretProvider = {
	async fetch(store, ref) {
		const vaultUrl = str(store.settings.vaultUrl);
		if (!vaultUrl || !/^https:\/\/[a-z0-9-]+\.vault\.(azure\.net|azure\.cn|usgovcloudapi\.net)\/?$/i.test(vaultUrl)) {
			throw new ExternalSecretError("Set the Key Vault URL, like https://my-vault.vault.azure.net.");
		}
		const [{ SecretClient }, identity] = await Promise.all([
			import("@azure/keyvault-secrets"),
			import("@azure/identity"),
		]);
		const tenantId = str(store.credentials.tenantId);
		const clientId = str(store.credentials.clientId);
		const clientSecret = str(store.credentials.clientSecret);
		const credential =
			tenantId && clientId && clientSecret
				? new identity.ClientSecretCredential(tenantId, clientId, clientSecret)
				: new identity.DefaultAzureCredential();
		try {
			const secret = await new SecretClient(vaultUrl, credential).getSecret(
				ref.name,
				ref.version ? { version: ref.version } : undefined
			);
			if (typeof secret.value !== "string") throw new ExternalSecretError("The Key Vault secret has no value.");
			return secret.value;
		} catch (error) {
			if (error instanceof ExternalSecretError) throw error;
			const code = (error as { code?: string }).code;
			throw new ExternalSecretError(`Azure Key Vault: ${code || (error as Error).name || "request failed"}`);
		}
	},
};

// ---------------------------------------------------------------- GCP

/**
 * GCP Secret Manager.
 *
 * settings: projectId; credentials: serviceAccountJson for a service account
 * key. Without it, workload identity / application default credentials.
 */
const gcp: ExternalSecretProvider = {
	async fetch(store, ref) {
		const { GoogleAuth } = await import("google-auth-library");
		let keyFile: Record<string, unknown> | undefined;
		if (str(store.credentials.serviceAccountJson)) {
			try {
				keyFile = JSON.parse(store.credentials.serviceAccountJson);
			} catch {
				throw new ExternalSecretError("The GCP service account key is not valid JSON.");
			}
		}
		// Accept a bare secret id (with the store's project) or a full resource name.
		const full = ref.name.startsWith("projects/")
			? ref.name
			: `projects/${str(store.settings.projectId) || ""}/secrets/${ref.name}`;
		if (!/^projects\/[a-z0-9-]+\/secrets\/[A-Za-z0-9_-]+(\/versions\/[A-Za-z0-9_-]+)?$/.test(full)) {
			throw new ExternalSecretError("Set the GCP project on this store, and use a valid secret id.");
		}
		const resource = full.includes("/versions/") ? full : `${full}/versions/${ref.version || "latest"}`;
		const auth = new GoogleAuth({
			scopes: ["https://www.googleapis.com/auth/cloud-platform"],
			...(keyFile ? { credentials: keyFile } : {}),
		});
		try {
			const client = await auth.getClient();
			const res = await client.request<{ payload?: { data?: string } }>({
				url: `https://secretmanager.googleapis.com/v1/${resource}:access`,
				timeout: 10_000,
			});
			const data = res.data?.payload?.data;
			if (!data) throw new ExternalSecretError("The GCP secret has no value.");
			return Buffer.from(data, "base64").toString("utf8");
		} catch (error) {
			if (error instanceof ExternalSecretError) throw error;
			const status = (error as { response?: { status?: number } }).response?.status;
			throw new ExternalSecretError(`GCP Secret Manager: ${status ? `HTTP ${status}` : "request failed"}`);
		}
	},
};

export const PROVIDERS: Record<ExternalProvider, ExternalSecretProvider> = { aws, hashicorp, azure, gcp };

/** Fetches a reference's value, applying its field. */
export async function fetchExternalSecret(store: StoreConfig, ref: SecretReference): Promise<string> {
	const raw = await PROVIDERS[store.provider].fetch(store, ref);
	// HashiCorp applies the field itself, against its structured data.
	return store.provider === "hashicorp" ? raw : pickField(raw, ref.field);
}
