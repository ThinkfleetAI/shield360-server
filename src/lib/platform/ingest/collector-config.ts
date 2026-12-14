import type { IngestPipelinePolicy } from "./pipeline";
import { DEFAULT_DATA_RETENTION, keptKinds, type DataRetentionSettings } from "@/lib/platform/retention/model";
// SHIELD: cost per end customer — customer ids on telemetry sent straight to the collector.
import type { CustomerIdentityPolicy } from "@/lib/platform/end-customers/identity";
// SHIELD: ingest caps — the processor's ingest_controls section.
import { ingestControlsSection } from "@/lib/ingest-controls/collector";
import type { Cap, LabelRule } from "@/lib/ingest-controls/model";

// The collector's side of the ingest pipeline settings.
//
// The bundled collector runs the shield360enrich processor with the rule
// files in the image. What the settings change — which steps run, whether a
// cost the SDK set is kept, the organisation's own redaction patterns — is
// rendered here as the one section of collector configuration that differs,
// and the OpAMP supervisor merges it over the collector's own file. Only the
// processor's section is sent, so nothing here can redirect an exporter or
// open a receiver.

const REMOTE_CONFIG_HEADER = [
	"# Rendered by Shield360 from the ingest pipeline settings.",
	"# The OpAMP supervisor merges this over the collector's own configuration.",
];

/** A YAML double-quoted scalar; JSON string syntax is a subset of it. */
function scalar(value: string): string {
	return JSON.stringify(value);
}

/**
 * SHIELD: data retention — the processor's content stage. Every flag stores
 * more when true and is false when absent, so a collector that never receives
 * this section stores no content (see the processor's ContentConfig).
 */
function contentSection(retention: DataRetentionSettings, fingerprintKey?: string): string[] {
	return [
		"    content:",
		`      store_prompts: ${retention.storeContent}`,
		`      store_tool_content: ${retention.storeToolContent}`,
		`      store_sensitive_values: ${retention.storeSensitiveValues}`,
		`      store_free_text: ${retention.storeFreeText}`,
		// SHIELD: activity provenance — agents' tokenized actions.
		`      store_actions: ${retention.storeActions}`,
		`      keep_personal_data: ${!retention.maskPii}`,
		// SHIELD: sensitive-value reveal — kinds kept unmasked while the rest is masked.
		`      keep_kinds: [${keptKinds(retention).join(", ")}]`,
		// SHIELD: the tenant's guard fingerprint key, so a masked e-mail address
		// becomes the shared token [email:fp_<8 hex>] rather than [email]. It is
		// the key every enrolled guard already holds; the platform never reads
		// the pushed configuration back or shows it.
		...(fingerprintKey && /^[0-9a-f]{16,128}$/.test(fingerprintKey) ? [`      fingerprint_key: ${scalar(fingerprintKey)}`] : []),
	];
}

/**
 * SHIELD: cost per end customer — the processor's customer_identity stage
 * applies the platform's rules (end-customers/identity.ts) to telemetry sent
 * straight to the collector: user ids as a keyed hash under the
 * organisation's account hash key, tenant ids hashed only when the
 * organisation chose it. `known: false` (the setting could not be read) keeps
 * neither id, as does a collector that never received this section. The key
 * travels only in this pushed configuration, as the fingerprint key does, and
 * is never read back, shown or logged.
 */
function customerIdentitySection(identity: CustomerIdentityPolicy | undefined): string[] {
	const known = !!identity && !identity.unknown;
	const key = known && identity?.hashKey && /^[0-9a-f]{16,128}$/.test(identity.hashKey) ? identity.hashKey : "";
	return [
		"    customer_identity:",
		`      known: ${known}`,
		`      hash_tenant_ids: ${known ? identity!.hashTenants === true : true}`,
		...(key ? [`      hash_key: ${scalar(key)}`] : []),
	];
}

export function renderCollectorRemoteConfig(
	policy: IngestPipelinePolicy,
	retention: DataRetentionSettings = DEFAULT_DATA_RETENTION,
	fingerprintKey?: string,
	customerIdentity?: CustomerIdentityPolicy,
	ingestControls?: { caps: readonly Cap[]; labels: readonly LabelRule[] }
): string {
	const patterns = policy.extraRedactionPatterns;
	const lines = [
		...REMOTE_CONFIG_HEADER,
		"processors:",
		"  shield360enrich:",
		"    mappings:",
		`      enabled: ${policy.mapVendorAttributes}`,
		"    redaction:",
		`      enabled: ${policy.redactSecrets}`,
		`      patterns:${patterns.length ? "" : " []"}`,
		...patterns.flatMap((pattern) => [
			`        - name: ${scalar(pattern.name)}`,
			`          regex: ${scalar(pattern.regex)}`,
		]),
		"    pricing:",
		`      enabled: ${policy.priceAtIngest}`,
		`      overwrite: ${policy.overwriteSdkCost}`,
		"    derive_totals: true",
		...contentSection(retention, fingerprintKey),
		...customerIdentitySection(customerIdentity),
		// SHIELD: ingest caps — the platform's marker on what it already controlled.
		...ingestControlsSection(ingestControls, "shield360.ingest.controlled"),
		"",
	];
	return lines.join("\n");
}
