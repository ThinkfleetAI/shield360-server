import getMessage from "@/constants/messages";
import type { SiemDestinationType } from "@/lib/platform/siem/types";

// The form for each kind of destination: which settings it has, which of them
// are secrets, and which name where the data goes. Shared by the settings
// screen (to draw the form) and the server (to validate and to split secrets
// from settings), so the two cannot disagree about what a field is.

export type SiemFieldKind = "text" | "url" | "secret" | "select" | "textarea" | "number";

export type SiemField = {
	key: string;
	label: string;
	kind: SiemFieldKind;
	required?: boolean;
	placeholder?: string;
	help?: string;
	options?: { value: string; label: string }[];
	defaultValue?: string;
	/**
	 * Names where the data (and so the stored secret) goes. Changing one
	 * requires the secrets to be entered again, so somebody who may edit a
	 * destination cannot redirect a stored token to a server of their own.
	 */
	endpoint?: boolean;
};

/** Datadog sites and their log intake hosts. A fixed list: no free-form host. */
export const DATADOG_SITES: Record<string, string> = {
	"datadoghq.com": "http-intake.logs.datadoghq.com",
	"us3.datadoghq.com": "http-intake.logs.us3.datadoghq.com",
	"us5.datadoghq.com": "http-intake.logs.us5.datadoghq.com",
	"datadoghq.eu": "http-intake.logs.datadoghq.eu",
	"ap1.datadoghq.com": "http-intake.logs.ap1.datadoghq.com",
	"ap2.datadoghq.com": "http-intake.logs.ap2.datadoghq.com",
	"ddog-gov.com": "http-intake.logs.ddog-gov.com",
};

export const SYSLOG_FORMATS = ["cef", "json"] as const;

export const DEFAULT_SPLUNK_SOURCETYPE = "shield360:ocsf";
export const DEFAULT_SENTINEL_STREAM = "Custom-Shield360Security_CL";
export const DEFAULT_ELASTIC_INDEX = "shield360-security";
export const DEFAULT_SYSLOG_PORT = "6514";
export const DEFAULT_WAZUH_PORT = "55000";
export const MIN_WEBHOOK_SECRET_LENGTH = 32;

export function siemFields(type: SiemDestinationType): SiemField[] {
	const m = getMessage();
	switch (type) {
		case "splunk_hec":
			return [
				{ key: "url", label: m.SIEM_FIELD_SPLUNK_URL, kind: "url", required: true, endpoint: true, placeholder: "https://splunk.example.com:8088", help: m.SIEM_FIELD_SPLUNK_URL_HELP },
				{ key: "token", label: m.SIEM_FIELD_SPLUNK_TOKEN, kind: "secret", required: true, help: m.SIEM_FIELD_SPLUNK_TOKEN_HELP },
				{ key: "sourcetype", label: m.SIEM_FIELD_SPLUNK_SOURCETYPE, kind: "text", defaultValue: DEFAULT_SPLUNK_SOURCETYPE },
				{ key: "index", label: m.SIEM_FIELD_SPLUNK_INDEX, kind: "text", help: m.SIEM_FIELD_SPLUNK_INDEX_HELP },
			];
		case "sentinel":
			return [
				{ key: "dceEndpoint", label: m.SIEM_FIELD_SENTINEL_DCE, kind: "url", required: true, endpoint: true, placeholder: "https://my-dce-abcd.eastus-1.ingest.monitor.azure.com" },
				{ key: "dcrImmutableId", label: m.SIEM_FIELD_SENTINEL_DCR, kind: "text", required: true, endpoint: true, placeholder: "dcr-00000000000000000000000000000000" },
				{ key: "streamName", label: m.SIEM_FIELD_SENTINEL_STREAM, kind: "text", required: true, endpoint: true, defaultValue: DEFAULT_SENTINEL_STREAM },
				{ key: "tenantId", label: m.SIEM_FIELD_SENTINEL_TENANT, kind: "text", required: true, endpoint: true, placeholder: "00000000-0000-0000-0000-000000000000" },
				{ key: "clientId", label: m.SIEM_FIELD_SENTINEL_CLIENT_ID, kind: "text", required: true, endpoint: true, placeholder: "00000000-0000-0000-0000-000000000000" },
				{ key: "clientSecret", label: m.SIEM_FIELD_SENTINEL_CLIENT_SECRET, kind: "secret", required: true },
			];
		case "datadog":
			return [
				{
					key: "site",
					label: m.SIEM_FIELD_DATADOG_SITE,
					kind: "select",
					required: true,
					endpoint: true,
					defaultValue: "datadoghq.com",
					options: Object.keys(DATADOG_SITES).map((site) => ({ value: site, label: site })),
				},
				{ key: "apiKey", label: m.SIEM_FIELD_DATADOG_API_KEY, kind: "secret", required: true },
				{ key: "service", label: m.SIEM_FIELD_DATADOG_SERVICE, kind: "text", defaultValue: "shield360" },
				{ key: "tags", label: m.SIEM_FIELD_DATADOG_TAGS, kind: "text", placeholder: "team:security,env:prod" },
			];
		case "elastic":
			return [
				{ key: "url", label: m.SIEM_FIELD_ELASTIC_URL, kind: "url", required: true, endpoint: true, placeholder: "https://my-deployment.es.us-east-1.aws.elastic.cloud" },
				{ key: "index", label: m.SIEM_FIELD_ELASTIC_INDEX, kind: "text", required: true, defaultValue: DEFAULT_ELASTIC_INDEX },
				{ key: "apiKey", label: m.SIEM_FIELD_ELASTIC_API_KEY, kind: "secret", required: true, help: m.SIEM_FIELD_ELASTIC_API_KEY_HELP },
			];
		case "webhook":
			return [
				{ key: "url", label: m.SIEM_FIELD_WEBHOOK_URL, kind: "url", required: true, endpoint: true, placeholder: "https://hooks.example.com/shield360" },
				{ key: "signingSecret", label: m.SIEM_FIELD_WEBHOOK_SECRET, kind: "secret", required: true, help: m.SIEM_FIELD_WEBHOOK_SECRET_HELP },
			];
		case "s3":
			return [
				{ key: "bucket", label: m.SIEM_FIELD_S3_BUCKET, kind: "text", required: true, endpoint: true, placeholder: "acme-security-logs" },
				{ key: "region", label: m.SIEM_FIELD_S3_REGION, kind: "text", required: true, endpoint: true, placeholder: "us-east-1" },
				{ key: "prefix", label: m.SIEM_FIELD_S3_PREFIX, kind: "text", placeholder: "shield360/" },
				{ key: "roleArn", label: m.SIEM_FIELD_S3_ROLE_ARN, kind: "text", required: true, endpoint: true, placeholder: "arn:aws:iam::123456789012:role/Shield360SiemExport", help: m.SIEM_FIELD_S3_ROLE_ARN_HELP },
			];
		case "syslog":
			return [
				{ key: "host", label: m.SIEM_FIELD_SYSLOG_HOST, kind: "text", required: true, endpoint: true, placeholder: "siem.example.com" },
				{ key: "port", label: m.SIEM_FIELD_SYSLOG_PORT, kind: "number", required: true, endpoint: true, defaultValue: DEFAULT_SYSLOG_PORT },
				{
					key: "format",
					label: m.SIEM_FIELD_SYSLOG_FORMAT,
					kind: "select",
					required: true,
					defaultValue: "cef",
					options: [
						{ value: "cef", label: m.SIEM_FIELD_SYSLOG_FORMAT_CEF },
						{ value: "json", label: m.SIEM_FIELD_SYSLOG_FORMAT_JSON },
					],
				},
				{ key: "caCertificate", label: m.SIEM_FIELD_SYSLOG_CA, kind: "textarea", endpoint: true, help: m.SIEM_FIELD_SYSLOG_CA_HELP },
			];
		// SHIELD: Wazuh — an API user allowed `event:ingest`, and the manager's certificate.
		case "wazuh":
			return [
				{ key: "host", label: m.SIEM_FIELD_WAZUH_HOST, kind: "text", required: true, endpoint: true, placeholder: "wazuh.example.com", help: m.SIEM_FIELD_WAZUH_HOST_HELP },
				{ key: "port", label: m.SIEM_FIELD_WAZUH_PORT, kind: "number", required: true, endpoint: true, defaultValue: DEFAULT_WAZUH_PORT },
				{ key: "username", label: m.SIEM_FIELD_WAZUH_USERNAME, kind: "text", required: true, endpoint: true, help: m.SIEM_FIELD_WAZUH_USERNAME_HELP },
				{ key: "password", label: m.SIEM_FIELD_WAZUH_PASSWORD, kind: "secret", required: true },
				{ key: "caCertificate", label: m.SIEM_FIELD_SYSLOG_CA, kind: "textarea", endpoint: true, help: m.SIEM_FIELD_WAZUH_CA_HELP },
				{ key: "certificateName", label: m.SIEM_FIELD_WAZUH_CERT_NAME, kind: "text", endpoint: true, placeholder: "wazuh-manager", help: m.SIEM_FIELD_WAZUH_CERT_NAME_HELP },
			];
	}
}

export const secretFieldKeys = (type: SiemDestinationType) =>
	siemFields(type).filter((f) => f.kind === "secret").map((f) => f.key);

export const endpointFieldKeys = (type: SiemDestinationType) =>
	siemFields(type).filter((f) => f.endpoint).map((f) => f.key);

export function siemTypeLabel(type: SiemDestinationType): string {
	const m = getMessage();
	const labels: Record<SiemDestinationType, string> = {
		splunk_hec: m.SIEM_TYPE_SPLUNK,
		sentinel: m.SIEM_TYPE_SENTINEL,
		datadog: m.SIEM_TYPE_DATADOG,
		elastic: m.SIEM_TYPE_ELASTIC,
		webhook: m.SIEM_TYPE_WEBHOOK,
		s3: m.SIEM_TYPE_S3,
		syslog: m.SIEM_TYPE_SYSLOG,
		wazuh: m.SIEM_TYPE_WAZUH,
	};
	return labels[type];
}
