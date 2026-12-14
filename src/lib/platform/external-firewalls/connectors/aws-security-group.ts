import {
	ENGINE_DESCRIPTION_PREFIX,
	type ApplyResult as NetworkApplyResult,
	type CloudFirewallConnector,
	type IngressPermission,
	type SecurityGroupChange,
	type SecurityGroupState,
} from "@/lib/platform/connectors/cloud-firewall/types";
import { liveHttpDeps, providerRequest, sanitizeDetail, type HttpDeps } from "../http";
import { signAwsRequest } from "../sigv4";
import { children, find, parseXml, textOf, type XmlNode } from "../xml";
import { liveAssumeRole, type AssumeRole } from "./aws-auth";
import { asProviderError } from "./cloudflare";
import type { ApplyResult, ExternalFirewallConnector, Plan, RemoteRule } from "./types";

// SHIELD: external firewalls — AWS security groups (EC2 Query API).
//
// A security group only ever allows traffic: there is no deny rule, so it
// cannot block an address, and it filters below HTTP, so it cannot see a
// path. The connector reads the chosen groups (shown on the settings page,
// so the team sees what is open) and reports every block as "not supported"
// (model.ts CAPABILITIES). Blocking at the network edge of a VPC needs a
// network ACL deny rule, which is a decision for the owner (PR body).
//
// It is also the network layer's connector (lib/platform/connectors/
// cloud-firewall, CloudFirewallConnector: describe / apply, with the engine's
// "shield360 rule <id>" descriptions) — see asCloudFirewallConnector and
// network-resolver.ts, which plugs attached groups into its registry.

const VERSION = "2016-11-15";

/** A rule as EC2 reports it: any protocol, including all (-1) and ICMP. */
export type RawPermission = { protocol: "tcp" | "udp" | "icmp" | "all"; fromPort: number; toPort: number; cidr: string; description: string };
export type RawSecurityGroup = { id: string; name: string; ingress: RawPermission[] };

/**
 * The network layer's view: TCP and UDP only. "All traffic" opens every TCP
 * and UDP port, so it is read as both; ICMP has no ports and is left out.
 */
export function toNetworkGroup(g: RawSecurityGroup): SecurityGroupState {
	const ingress: IngressPermission[] = [];
	for (const p of g.ingress) {
		if (p.protocol === "tcp" || p.protocol === "udp") ingress.push({ ...p, protocol: p.protocol });
		else if (p.protocol === "all") for (const protocol of ["tcp", "udp"] as const) ingress.push({ ...p, protocol, fromPort: 0, toPort: 65535 });
	}
	return { id: g.id, name: g.name, ingress };
}

function classify(status: number, _body: unknown, text: string) {
	const doc = parseXml(text);
	const code = textOf(find(doc, "Error"), "Code");
	const detail = sanitizeDetail(code || `HTTP ${status}`);
	if (!code) return null;
	if (/UnauthorizedOperation|AccessDenied/.test(code)) return { code: "forbidden" as const, retryable: false, detail };
	if (/AuthFailure|InvalidClientTokenId|SignatureDoesNotMatch|ExpiredToken|RequestExpired/.test(code)) return { code: "auth_failed" as const, retryable: false, detail };
	if (/NotFound/.test(code)) return { code: "not_found" as const, retryable: false, detail };
	if (/RulesPerSecurityGroupLimitExceeded|LimitExceeded/.test(code)) return { code: "quota" as const, retryable: false, detail };
	if (/Throttling|RequestLimitExceeded/.test(code)) return { code: "rate_limited" as const, retryable: true, detail };
	if (/InvalidPermission\.Duplicate/.test(code)) return { code: "conflict" as const, retryable: false, detail };
	return { code: "rejected" as const, retryable: false, detail };
}

const protocolOf = (raw: string): RawPermission["protocol"] => (raw === "-1" ? "all" : raw === "tcp" || raw === "udp" || raw === "icmp" ? raw : "all");

export function parseSecurityGroups(xml: string): RawSecurityGroup[] {
	const doc = parseXml(xml);
	const info = find(doc, "securityGroupInfo");
	return children(info, "item").map((group) => {
		const ingress: RawPermission[] = [];
		for (const perm of children(find(group, "ipPermissions"), "item")) {
			const protocol = protocolOf(textOf(perm, "ipProtocol"));
			const fromPort = Number(textOf(perm, "fromPort") || (protocol === "all" ? 0 : -1));
			const toPort = Number(textOf(perm, "toPort") || (protocol === "all" ? 65535 : -1));
			const ranges = (node: XmlNode | undefined, cidrTag: string) =>
				children(node, "item").map((r) => ({ protocol, fromPort, toPort, cidr: textOf(r, cidrTag), description: textOf(r, "description") }));
			ingress.push(...ranges(perm.children.find((c) => c.name === "ipRanges"), "cidrIp"), ...ranges(perm.children.find((c) => c.name === "ipv6Ranges"), "cidrIpv6"));
		}
		return { id: textOf(group, "groupId"), name: textOf(group, "groupName"), ingress };
	});
}

export type AwsSecurityGroupConfig = { region: string; roleArn: string; securityGroupIds: string[]; externalId: string };

export class AwsSecurityGroupConnector implements ExternalFirewallConnector {
	readonly provider = "aws_security_group" as const;

	constructor(
		private readonly firewallId: string,
		private readonly config: AwsSecurityGroupConfig,
		private readonly deps: HttpDeps = liveHttpDeps,
		private readonly assumeRole: AssumeRole = liveAssumeRole
	) {}

	private async call(params: Record<string, string>, idempotent: boolean): Promise<string> {
		const credentials = await this.assumeRole({ roleArn: this.config.roleArn, externalId: this.config.externalId, region: this.config.region, sessionName: `shield360-fw-${this.firewallId}` });
		const url = `https://ec2.${this.config.region}.amazonaws.com/`;
		const body = new URLSearchParams({ ...params, Version: VERSION }).toString();
		const res = await providerRequest(
			{
				limiterKey: `aws_ec2:${this.config.roleArn}:${this.config.region}`,
				url,
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
				body,
				idempotent,
				classify,
				sign: (headers) => signAwsRequest({ method: "POST", url, headers, body, service: "ec2", region: this.config.region, credentials, now: new Date(this.deps.now()) }),
			},
			this.deps
		);
		return res.text;
	}

	/** The groups as EC2 reports them. */
	async describeRaw(): Promise<RawSecurityGroup[]> {
		const params: Record<string, string> = { Action: "DescribeSecurityGroups" };
		this.config.securityGroupIds.forEach((id, i) => (params[`GroupId.${i + 1}`] = id));
		return parseSecurityGroups(await this.call(params, true));
	}

	/** The network layer's describe. */
	async describe(): Promise<SecurityGroupState[]> {
		return (await this.describeRaw()).map(toNetworkGroup);
	}

	async test(): Promise<void> {
		await this.describeRaw();
	}

	async readRules(): Promise<RemoteRule[]> {
		const groups = await this.describeRaw();
		return groups.flatMap((g) =>
			g.ingress.map((p) => ({
				ref: `${g.id}|${p.protocol}|${p.fromPort}|${p.toPort}|${p.cidr}`,
				name: `${g.name || g.id}: ${p.description || ""}`.trim().slice(0, 120),
				// The network layer's rules (#981) are Shield360's; blocks never are (none can be written).
				owned: p.description.startsWith(ENGINE_DESCRIPTION_PREFIX),
				key: null,
				action: "allow",
				summary: `${p.protocol} ${p.fromPort === p.toPort ? p.fromPort : `${p.fromPort}-${p.toPort}`} from ${p.cidr}`,
			}))
		);
	}

	/** Blocks are never planned here (no deny rule exists); an empty result, never a silent success for an entry. */
	async apply(plan: Plan): Promise<ApplyResult> {
		return { added: {}, removed: [], failed: plan.add.map((e) => ({ key: e.key, ref: null, error: asProviderError(new Error("unsupported")) })) };
	}

	/** #981's apply: authorize and revoke allow rules; only Shield360-described ones are ever revoked. */
	async applyChanges(changes: SecurityGroupChange[]): Promise<NetworkApplyResult> {
		let applied = 0;
		const failed: { groupId: string; reason: string }[] = [];
		const encode = (action: string, groupId: string, perms: IngressPermission[]) => {
			const params: Record<string, string> = { Action: action, GroupId: groupId };
			perms.forEach((p, i) => {
				const n = i + 1;
				params[`IpPermissions.${n}.IpProtocol`] = p.protocol;
				params[`IpPermissions.${n}.FromPort`] = String(p.fromPort);
				params[`IpPermissions.${n}.ToPort`] = String(p.toPort);
				const v6 = p.cidr.includes(":");
				params[`IpPermissions.${n}.${v6 ? "Ipv6Ranges" : "IpRanges"}.1.${v6 ? "CidrIpv6" : "CidrIp"}`] = p.cidr;
				params[`IpPermissions.${n}.${v6 ? "Ipv6Ranges" : "IpRanges"}.1.Description`] = p.description.slice(0, 255);
			});
			return params;
		};
		for (const change of changes) {
			try {
				const revoke = change.remove.filter((p) => p.description.startsWith(ENGINE_DESCRIPTION_PREFIX));
				if (change.add.length) await this.call(encode("AuthorizeSecurityGroupIngress", change.groupId, change.add), false);
				if (revoke.length) await this.call(encode("RevokeSecurityGroupIngress", change.groupId, revoke), true);
				applied++;
			} catch (error) {
				failed.push({ groupId: change.groupId, reason: asProviderError(error).code });
			}
		}
		return { applied, failed };
	}
}

/** The network layer's connector (CloudFirewallConnector) over this client. */
export function asCloudFirewallConnector(c: AwsSecurityGroupConnector, binding: { accountId: string; region: string; securityGroupIds: string[] }): CloudFirewallConnector {
	return {
		provider: "aws" as const,
		binding: { provider: "aws" as const, ...binding },
		describe: () => c.describe(),
		apply: (changes: SecurityGroupChange[]) => c.applyChanges(changes),
	};
}

