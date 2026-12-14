// SHIELD: cloud metrics — the least-privilege setup a customer copies into
// their cloud: an AWS role Shield360 assumes with an external ID (read-only
// CloudWatch and tag reads), an Azure service principal with Monitoring
// Reader, a Google service account with Monitoring Viewer. Commands and
// policies are code, not prose; their explanations are in en.ts. Pure.

export const AWS_ROLE_NAME = "Shield360CloudMetrics";

/** What the role may do: read metrics and tags, nothing else. */
export function awsPermissionPolicy(): string {
	return JSON.stringify(
		{
			Version: "2012-10-17",
			Statement: [{ Sid: "Shield360CloudMetricsRead", Effect: "Allow", Action: ["cloudwatch:ListMetrics", "cloudwatch:GetMetricData", "tag:GetResources"], Resource: "*" }],
		},
		null,
		2
	);
}

/**
 * SHIELD: Investigate an issue — the optional statement that lets an
 * investigation read CloudWatch Logs live: filter events and run Logs
 * Insights queries on the log groups named, nothing else. Added to the same
 * role only when log groups are set on the connection.
 */
export const AWS_LOGS_ACTIONS = ["logs:FilterLogEvents", "logs:StartQuery", "logs:GetQueryResults", "logs:StopQuery"] as const;

export function awsLogsPermissionPolicy(logGroups: { region: string | null; name: string }[] = []): string {
	const resources = logGroups.length
		? logGroups.flatMap((g) => [`arn:aws:logs:${g.region || "*"}:*:log-group:${g.name}`, `arn:aws:logs:${g.region || "*"}:*:log-group:${g.name}:*`])
		: ["arn:aws:logs:*:*:log-group:*"];
	// GetQueryResults and StopQuery name a query, not a log group: AWS allows only "*" for them.
	return JSON.stringify(
		{
			Version: "2012-10-17",
			Statement: [
				{ Sid: "Shield360InvestigateLogsRead", Effect: "Allow", Action: ["logs:FilterLogEvents", "logs:StartQuery"], Resource: resources },
				{ Sid: "Shield360InvestigateLogsQueryResults", Effect: "Allow", Action: ["logs:GetQueryResults", "logs:StopQuery"], Resource: "*" },
			],
		},
		null,
		2
	);
}

/** Who may assume the role: Shield360's principal, only with this connection's external ID. */
export function awsTrustPolicy(principalArn: string, externalId: string): string {
	return JSON.stringify(
		{
			Version: "2012-10-17",
			Statement: [{ Effect: "Allow", Principal: { AWS: principalArn }, Action: "sts:AssumeRole", Condition: { StringEquals: { "sts:ExternalId": externalId } } }],
		},
		null,
		2
	);
}

export function awsCliCommands(): string {
	return [
		`aws iam create-role --role-name ${AWS_ROLE_NAME} --assume-role-policy-document file://trust-policy.json`,
		`aws iam put-role-policy --role-name ${AWS_ROLE_NAME} --policy-name Shield360CloudMetricsRead --policy-document file://permissions.json`,
		`aws iam get-role --role-name ${AWS_ROLE_NAME} --query Role.Arn --output text`,
	].join("\n");
}

export function azureCliCommands(subscriptions: string[]): string {
	const scopes = (subscriptions.length ? subscriptions : ["<subscription-id>"]).map((s) => `/subscriptions/${s}`).join(" ");
	return `az ad sp create-for-rbac --name Shield360CloudMetrics --role "Monitoring Reader" --scopes ${scopes}`;
}

export function gcpCliCommands(projects: string[]): string {
	const project = projects[0] || "<project-id>";
	const account = `shield360-metrics@${project}.iam.gserviceaccount.com`;
	return [
		`gcloud iam service-accounts create shield360-metrics --project ${project} --display-name "Shield360 cloud metrics"`,
		...(projects.length ? projects : [project]).map((p) => `gcloud projects add-iam-policy-binding ${p} --member serviceAccount:${account} --role roles/monitoring.viewer`),
		`gcloud iam service-accounts keys create shield360-key.json --iam-account ${account}`,
	].join("\n");
}
