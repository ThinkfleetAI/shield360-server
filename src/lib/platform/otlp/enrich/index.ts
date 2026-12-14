import type { ModelPrice } from "@/lib/platform/collector/pricing";
import {
	getIngestPipelinePolicyCached,
	type IngestPipelinePolicy,
} from "@/lib/platform/ingest/pipeline";
import type { OtlpSignal } from "../decode";
import type { Row, TableRows } from "../rows";
import { OTEL_TABLES } from "../schema";
import { fillBuildInfo } from "./build-info";
import { applyMappings, deriveTotalTokens } from "./mapping";
import { priceSpanAttributes, priceTableFor } from "./pricing";
import { createRedactor, redactMap, type Redactor } from "./redact";

// The platform's twin of the collector's shield360enrich processor.
//
// Rows written by the platform (lib/platform/otlp/write.ts) pass through here
// before the insert, in the same order the collector runs its steps: mapping,
// then redaction, then pricing. The rules are the same files; the switches
// are the same policy. What differs is only where the rows are going.

export type EnrichOptions = {
	policy: IngestPipelinePolicy;
	/** The tenant's price table; without it nothing is priced. */
	prices?: ModelPrice[];
	redactor?: Redactor;
};

export type EnrichSummary = { mapped: number; redacted: number; priced: number };

type StringMap = Record<string, string>;

function mapOf(value: unknown): StringMap | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as StringMap) : undefined;
}

function redactorFor(options: EnrichOptions): Redactor | null {
	if (!options.policy.redactSecrets) return null;
	return options.redactor ?? createRedactor(options.policy.extraRedactionPatterns);
}

/** Enriches `otel_traces` rows in place. */
export function enrichTraceRows(rows: Row[], options: EnrichOptions): EnrichSummary {
	const summary: EnrichSummary = { mapped: 0, redacted: 0, priced: 0 };
	const redact = redactorFor(options);
	const prices = options.policy.priceAtIngest ? options.prices ?? [] : [];

	for (const row of rows) {
		const span = mapOf(row.SpanAttributes);
		const resource = mapOf(row.ResourceAttributes) ?? {};
		if (!span) continue;

		// Release and commit from pod metadata when the SDK did not send them.
		// Best effort per row: a value it cannot read must not fail the batch,
		// which would strip every row's content (write.ts fails closed).
		try {
			fillBuildInfo(resource);
		} catch {
			// Leave the row's build attributes as they came.
		}
		if (options.policy.mapVendorAttributes) {
			summary.mapped += applyMappings({ span, resource });
			deriveTotalTokens(span);
		}
		if (redact) {
			summary.redacted += redactMap(resource, redact);
			summary.redacted += redactMap(span, redact);
			const events = Array.isArray(row["Events.Attributes"]) ? (row["Events.Attributes"] as unknown[]) : [];
			for (const event of events) summary.redacted += redactMap(mapOf(event), redact);
		}
		if (prices.length && priceSpanAttributes(span, prices, { overwrite: options.policy.overwriteSdkCost })) {
			summary.priced += 1;
		}
	}
	return summary;
}

/** Scrubs `otel_logs` rows in place: body, log attributes and resource attributes. */
export function enrichLogRows(rows: Row[], options: EnrichOptions): EnrichSummary {
	const summary: EnrichSummary = { mapped: 0, redacted: 0, priced: 0 };
	const redact = redactorFor(options);
	if (!redact) return summary;
	for (const row of rows) {
		summary.redacted += redactMap(mapOf(row.ResourceAttributes), redact);
		summary.redacted += redactMap(mapOf(row.LogAttributes), redact);
		if (typeof row.Body === "string") {
			const out = redact(row.Body);
			if (out !== row.Body) {
				row.Body = out;
				summary.redacted += 1;
			}
		}
	}
	return summary;
}

/**
 * Enriches the rows of one export request for `databaseConfigId`, reading the
 * tenant's policy and, when pricing is on, its price table.
 */
export async function enrichTables(
	signal: OtlpSignal,
	tables: TableRows[],
	databaseConfigId: string
): Promise<EnrichSummary> {
	const summary: EnrichSummary = { mapped: 0, redacted: 0, priced: 0 };
	if (signal === "metrics") return summary;

	const policy = await getIngestPipelinePolicyCached(databaseConfigId);
	const options: EnrichOptions = { policy };
	if (signal === "traces" && policy.priceAtIngest) {
		options.prices = await priceTableFor(databaseConfigId);
	}
	for (const { table, rows } of tables) {
		let part: EnrichSummary | null = null;
		if (table === OTEL_TABLES.traces) part = enrichTraceRows(rows, options);
		else if (table === OTEL_TABLES.logs) part = enrichLogRows(rows, options);
		if (!part) continue;
		summary.mapped += part.mapped;
		summary.redacted += part.redacted;
		summary.priced += part.priced;
	}
	return summary;
}
