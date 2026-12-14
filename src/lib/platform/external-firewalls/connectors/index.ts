import { SECRET_FIELD, type ExternalFirewallProvider, type FirewallConfig } from "../model";
import { ProviderError, liveHttpDeps, type HttpDeps } from "../http";
import { liveAssumeRole, type AssumeRole } from "./aws-auth";
import { AwsSecurityGroupConnector } from "./aws-security-group";
import { AwsWafConnector, type AwsWafConfig } from "./aws-waf";
import { AzureConnector, liveAzureToken, type AzureConfig, type AzureTokenProvider } from "./azure";
import { CloudflareConnector } from "./cloudflare";
import { GcpCloudArmorConnector, liveGcpToken, type GcpConfig, type GcpTokenProvider } from "./gcp";
import type { ExternalFirewallConnector } from "./types";

// SHIELD: external firewalls — the client for a stored firewall. The secret is
// passed in decrypted by the caller (store.ts secretOf) and lives only in the
// connector instance for the length of one operation.

export type ConnectorDeps = { http: HttpDeps; assumeRole: AssumeRole; azureToken: AzureTokenProvider; gcpToken: GcpTokenProvider };
export const liveConnectorDeps: ConnectorDeps = { http: liveHttpDeps, assumeRole: liveAssumeRole, azureToken: liveAzureToken, gcpToken: liveGcpToken };

export type ConnectorSource = { id: string; provider: ExternalFirewallProvider; config: FirewallConfig; externalId: string | null; secret: string | null };

export function connectorFor(source: ConnectorSource, deps: ConnectorDeps = liveConnectorDeps): ExternalFirewallConnector {
	const { id, provider, config } = source;
	if (SECRET_FIELD[provider] && !source.secret) throw new ProviderError("misconfigured", false, "secret missing");
	const secret = source.secret ?? "";
	switch (provider) {
		case "cloudflare":
			return new CloudflareConnector(id, { zoneId: String(config.zoneId) }, secret, deps.http);
		case "aws_waf":
			if (!source.externalId) throw new ProviderError("misconfigured", false, "external id missing");
			return new AwsWafConnector(id, { ...(config as unknown as Omit<AwsWafConfig, "externalId">), externalId: source.externalId }, deps.http, deps.assumeRole);
		case "aws_security_group":
			if (!source.externalId) throw new ProviderError("misconfigured", false, "external id missing");
			return new AwsSecurityGroupConnector(id, { region: String(config.region), roleArn: String(config.roleArn), securityGroupIds: (config.securityGroupIds as string[]) ?? [], externalId: source.externalId }, deps.http, deps.assumeRole);
		case "azure_front_door_waf":
		case "azure_app_gateway_waf":
		case "azure_nsg":
			return new AzureConnector(provider, id, config as unknown as AzureConfig, secret, deps.http, deps.azureToken);
		case "gcp_cloud_armor":
			return new GcpCloudArmorConnector(id, config as unknown as GcpConfig, secret, deps.http, deps.gcpToken);
	}
}
