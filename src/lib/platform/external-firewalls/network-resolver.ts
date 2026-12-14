import prisma from "@/lib/prisma";
import { setCloudFirewallResolver } from "@/lib/platform/connectors/cloud-firewall/registry";
import type { CloudFirewallConnector } from "@/lib/platform/connectors/cloud-firewall/types";
import { liveConnectorDeps, type ConnectorDeps } from "./connectors";
import { asCloudFirewallConnector, AwsSecurityGroupConnector } from "./connectors/aws-security-group";
import { configOf, type FirewallRow } from "./store";

// SHIELD: external firewalls — the network layer's resolver (#981,
// connectors/cloud-firewall/registry.ts). An environment's port rules go to
// the enabled AWS security-group firewall attached to it in Settings →
// Integrations → External firewalls; with none attached the registry keeps
// answering "none" and port rules say they need a connector.

export async function resolveNetworkFirewall(databaseConfigId: string, deps: ConnectorDeps = liveConnectorDeps): Promise<CloudFirewallConnector | null> {
	const links = await prisma.externalFirewallEnvironment.findMany({ where: { databaseConfigId }, select: { firewallId: true }, take: 50 });
	if (!links.length) return null;
	const row = (await prisma.externalFirewall.findFirst({
		where: { id: { in: links.map((l) => l.firewallId) }, provider: "aws_security_group", enabled: true },
		orderBy: { createdAt: "asc" },
	})) as FirewallRow | null;
	if (!row?.externalId) return null;
	const config = configOf(row);
	const region = String(config.region ?? "");
	const roleArn = String(config.roleArn ?? "");
	const securityGroupIds = Array.isArray(config.securityGroupIds) ? (config.securityGroupIds as string[]) : [];
	const client = new AwsSecurityGroupConnector(row.id, { region, roleArn, securityGroupIds, externalId: row.externalId }, deps.http, deps.assumeRole);
	return asCloudFirewallConnector(client, { accountId: roleArn.split(":")[4] ?? "", region, securityGroupIds });
}

let installed = false;

/** Called once at startup (startup/node.ts). */
export function installNetworkFirewallResolver() {
	if (installed) return;
	installed = true;
	setCloudFirewallResolver((databaseConfigId) => resolveNetworkFirewall(databaseConfigId));
}
