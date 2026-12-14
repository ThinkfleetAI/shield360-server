import type { ExternalFirewallProvider, FirewallConfig } from "./model";

// SHIELD: external firewalls — the least-privilege grant each provider needs,
// as the customer pastes it: the Cloudflare token's permission, the AWS role's
// permissions and trust policy (with this firewall's external id), the Azure
// custom role's actions and the GCP custom role's permissions. Pure and
// client-safe: the setup panel shows these, and the tests check they parse.

const str = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);

export const CLOUDFLARE_TOKEN_PERMISSIONS = ["Zone → Zone WAF → Edit"];

export function awsTrustPolicy(principalArn: string | null, externalId: string | null): string {
	return JSON.stringify(
		{
			Version: "2012-10-17",
			Statement: [
				{
					Effect: "Allow",
					Principal: { AWS: principalArn || "<Shield360 principal ARN>" },
					Action: "sts:AssumeRole",
					Condition: { StringEquals: { "sts:ExternalId": externalId || "<external id shown after you save>" } },
				},
			],
		},
		null,
		2
	);
}

export function awsPermissionPolicy(provider: "aws_waf" | "aws_security_group", config: FirewallConfig): string {
	if (provider === "aws_security_group") {
		// DescribeSecurityGroups has no resource-level permissions.
		return JSON.stringify({ Version: "2012-10-17", Statement: [{ Sid: "ReadSecurityGroups", Effect: "Allow", Action: ["ec2:DescribeSecurityGroups"], Resource: "*" }] }, null, 2);
	}
	const cloudfront = config.scope === "CLOUDFRONT";
	const region = cloudfront ? "us-east-1" : str(config.region, "<region>");
	const scope = cloudfront ? "global" : "regional";
	const account = str(String(config.roleArn ?? "").split(":")[4], "<account id>");
	const arn = (rest: string) => `arn:aws:wafv2:${region}:${account}:${scope}/${rest}`;
	return JSON.stringify(
		{
			Version: "2012-10-17",
			Statement: [
				{ Sid: "ReadAndUpdateTheWebAcl", Effect: "Allow", Action: ["wafv2:GetWebACL", "wafv2:UpdateWebACL"], Resource: arn(`webacl/${str(config.webAclName, "<web ACL name>")}/${str(config.webAclId, "<web ACL id>")}`) },
				{ Sid: "ListIpSets", Effect: "Allow", Action: ["wafv2:ListIPSets"], Resource: arn("ipset/*/*") },
				{ Sid: "OwnIpSetsOnly", Effect: "Allow", Action: ["wafv2:CreateIPSet", "wafv2:GetIPSet", "wafv2:DeleteIPSet", "wafv2:TagResource"], Resource: arn("ipset/shield360-*/*") },
				// UpdateWebACL also needs permission on everything the ACL already references.
				{ Sid: "ResourcesTheAclReferences", Effect: "Allow", Action: ["wafv2:UpdateWebACL"], Resource: [arn("ipset/*/*"), arn("rulegroup/*/*"), arn("managedruleset/*/*"), arn("regexpatternset/*/*")] },
			],
		},
		null,
		2
	);
}

export const AZURE_ROLE_ACTIONS: Record<"azure_front_door_waf" | "azure_app_gateway_waf" | "azure_nsg", string[]> = {
	azure_front_door_waf: ["Microsoft.Network/frontDoorWebApplicationFirewallPolicies/read", "Microsoft.Network/frontDoorWebApplicationFirewallPolicies/write"],
	azure_app_gateway_waf: ["Microsoft.Network/ApplicationGatewayWebApplicationFirewallPolicies/read", "Microsoft.Network/ApplicationGatewayWebApplicationFirewallPolicies/write"],
	azure_nsg: [
		"Microsoft.Network/networkSecurityGroups/read",
		"Microsoft.Network/networkSecurityGroups/securityRules/read",
		"Microsoft.Network/networkSecurityGroups/securityRules/write",
		"Microsoft.Network/networkSecurityGroups/securityRules/delete",
	],
};

export function azureCustomRole(provider: keyof typeof AZURE_ROLE_ACTIONS, config: FirewallConfig): string {
	const scope = `/subscriptions/${str(config.subscriptionId, "<subscription id>")}/resourceGroups/${str(config.resourceGroup, "<resource group>")}`;
	return JSON.stringify({ Name: "Shield360 firewall entries", IsCustom: true, Description: "Lets Shield360 read the policy and write its own rules.", Actions: AZURE_ROLE_ACTIONS[provider], NotActions: [], AssignableScopes: [scope] }, null, 2);
}

export const GCP_ROLE_PERMISSIONS = ["compute.securityPolicies.get", "compute.securityPolicies.update"];

/** What the setup panel shows for a provider. */
export function setupSnippets(provider: ExternalFirewallProvider, config: FirewallConfig, externalId: string | null, principalArn: string | null): { label: "token" | "permissions" | "trust" | "role"; text: string }[] {
	switch (provider) {
		case "cloudflare":
			return [{ label: "token", text: CLOUDFLARE_TOKEN_PERMISSIONS.join("\n") }];
		case "aws_waf":
		case "aws_security_group":
			return [
				{ label: "permissions", text: awsPermissionPolicy(provider, config) },
				{ label: "trust", text: awsTrustPolicy(principalArn, externalId) },
			];
		case "azure_front_door_waf":
		case "azure_app_gateway_waf":
		case "azure_nsg":
			return [{ label: "role", text: azureCustomRole(provider, config) }];
		case "gcp_cloud_armor":
			return [{ label: "role", text: GCP_ROLE_PERMISSIONS.join("\n") }];
	}
}
