/**
 * SHIELD: the address of a ClickHouse connector, and the tables it reads.
 *
 * A host may be a bare name or address, or an http:// or https:// URL; a TLS
 * switch may say the same. Where neither does, the port decides: 8443 and
 * 9440 are ClickHouse's TLS ports (ClickHouse Cloud listens on 8443 only), so
 * they mean https. Anything else stays http, as before.
 *
 * The scheme is stored on the host (`https://host`), which every connection
 * builder (`constructURL`) already honours, so no reader has to change.
 *
 * The final URL passes the same SSRF check as every outbound connector
 * request: private networks are allowed — a ClickHouse connector is
 * explicitly configured and often next to Shield360 — but cloud metadata
 * addresses never are, by name or by what the name resolves to.
 */

import {
	CLICKHOUSE_ENDPOINT_PORT_CONFLICT,
	CLICKHOUSE_ENDPOINT_PORT_INVALID,
	CLICKHOUSE_ENDPOINT_SCHEME_INVALID,
	CLICKHOUSE_ENDPOINT_TLS_CONFLICT,
	CLICKHOUSE_ENDPOINT_URL_PARTS_INVALID,
	CLICKHOUSE_LOGS_TABLE,
	CLICKHOUSE_METRICS_TABLE,
	CLICKHOUSE_TABLE_NAME_INVALID,
	CLICKHOUSE_TRACES_TABLE,
} from "@/constants/messages/en";
import { validateDatabaseHost } from "@/utils/validation";
import {
	assertPublicUrl,
	type LookupFn,
} from "@/lib/platform/connectors/datasource/http/safe-fetch";

/** Ports that imply TLS when nothing else says. */
export const CLICKHOUSE_TLS_PORTS = new Set(["8443", "9440"]);

export const DEFAULT_TRACES_TABLE = "otel_traces";
export const DEFAULT_LOGS_TABLE = "otel_logs";
/** The OTel exporter's metrics tables are `<prefix>_gauge`, `<prefix>_sum`, … */
export const DEFAULT_METRICS_PREFIX = "otel_metrics";

export class ClickHouseEndpointError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ClickHouseEndpointError";
	}
}

export type ClickHouseEndpoint = {
	/** What is stored: the bare host, or `https://host` / `http://host` when the scheme was chosen. */
	host: string;
	port: string;
	secure: boolean;
	/** The URL a client connects to. */
	url: string;
};

const SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//;
const AUTHORITY = /^(?:https?):\/\/(\[[^\]/]+\]|[^/:?#@[\]]+)(?::(\d+))?\/?$/i;

function parseSecure(value: unknown): boolean | undefined {
	if (value === true || value === false) return value;
	const text = String(value ?? "").trim().toLowerCase();
	if (["true", "on", "1", "yes"].includes(text)) return true;
	if (["false", "off", "0", "no"].includes(text)) return false;
	return undefined;
}

function validPort(value: string): string {
	if (!/^\d{1,5}$/.test(value)) throw new ClickHouseEndpointError(CLICKHOUSE_ENDPOINT_PORT_INVALID);
	const n = Number(value);
	if (n < 1 || n > 65535) throw new ClickHouseEndpointError(CLICKHOUSE_ENDPOINT_PORT_INVALID);
	return String(n);
}

/** The host without any scheme: what identifies the server. */
export function clickHouseHostName(host: unknown): string {
	return String(host ?? "").trim().replace(SCHEME, "").replace(/\/+$/, "");
}

/**
 * Normalise a host, port and optional TLS switch into what is stored and the
 * URL connected to. Throws `ClickHouseEndpointError` with a message to show.
 */
export function normalizeClickHouseEndpoint(input: {
	host: unknown;
	port: unknown;
	secure?: unknown;
}): ClickHouseEndpoint {
	const raw = String(input.host ?? "").trim();
	if (!raw) throw new ClickHouseEndpointError("No host provided");
	const portField = String(input.port ?? "").trim();
	const secureFlag = parseSecure(input.secure);

	let scheme: "http" | "https" | "" = "";
	let hostname = raw;
	let urlPort = "";
	const schemeMatch = SCHEME.exec(raw);
	if (schemeMatch) {
		const given = schemeMatch[1].toLowerCase();
		if (given !== "http" && given !== "https") {
			throw new ClickHouseEndpointError(CLICKHOUSE_ENDPOINT_SCHEME_INVALID);
		}
		let parsed: URL;
		try {
			parsed = new URL(raw);
		} catch {
			throw new ClickHouseEndpointError(CLICKHOUSE_ENDPOINT_SCHEME_INVALID);
		}
		if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== "/")) {
			throw new ClickHouseEndpointError(CLICKHOUSE_ENDPOINT_URL_PARTS_INVALID);
		}
		const authority = AUTHORITY.exec(raw);
		if (!authority) throw new ClickHouseEndpointError(CLICKHOUSE_ENDPOINT_URL_PARTS_INVALID);
		scheme = given;
		hostname = authority[1];
		urlPort = authority[2] || "";
	}

	if (urlPort && portField && validPort(urlPort) !== validPort(portField)) {
		throw new ClickHouseEndpointError(CLICKHOUSE_ENDPOINT_PORT_CONFLICT);
	}
	const port = validPort(urlPort || portField);

	if (scheme && secureFlag !== undefined && secureFlag !== (scheme === "https")) {
		throw new ClickHouseEndpointError(CLICKHOUSE_ENDPOINT_TLS_CONFLICT);
	}
	const secure = scheme ? scheme === "https" : secureFlag ?? CLICKHOUSE_TLS_PORTS.has(port);

	const check = validateDatabaseHost(hostname, { allowPrivateNetwork: true });
	if (!check.valid) throw new ClickHouseEndpointError(check.error || "Invalid host");

	const storedScheme = scheme || (secure ? "https" : "");
	return {
		host: storedScheme ? `${storedScheme}://${hostname}` : hostname,
		port,
		secure,
		url: `${secure ? "https" : "http"}://${hostname}:${port}`,
	};
}

/**
 * The SSRF check on the final URL: private networks allowed, cloud metadata
 * addresses refused by name and by every address the name resolves to.
 */
export async function assertClickHouseEndpointAllowed(
	url: string,
	options: { lookup?: LookupFn } = {}
): Promise<void> {
	try {
		await assertPublicUrl(url, { allowHttp: true, allowPrivateNetwork: true, lookup: options.lookup });
	} catch (error) {
		throw new ClickHouseEndpointError((error as Error).message);
	}
}

/** Normalise, then check, an endpoint before anything connects to it. */
export async function prepareClickHouseEndpoint(
	input: { host: unknown; port: unknown; secure?: unknown },
	options: { lookup?: LookupFn } = {}
): Promise<ClickHouseEndpoint> {
	const endpoint = normalizeClickHouseEndpoint(input);
	await assertClickHouseEndpointAllowed(endpoint.url, options);
	return endpoint;
}

// ---------------------------------------------------------------------------
// Telemetry tables
// ---------------------------------------------------------------------------

const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export type TelemetryTables = {
	tracesTable: string | null;
	logsTable: string | null;
	metricsTable: string | null;
};

function tableName(value: unknown, fallback: string, label: string): string | null {
	if (value === undefined || value === null) return null;
	const text = String(value).trim().replace(/^`|`$/g, "");
	if (!text || text === fallback) return null;
	if (!TABLE_NAME.test(text)) throw new ClickHouseEndpointError(CLICKHOUSE_TABLE_NAME_INVALID(label));
	return text;
}

/**
 * The tables a connector reads. A default or empty name is stored as null,
 * so a connector on the defaults follows them; anything else must be a plain
 * identifier, because it is written into SQL.
 */
export function normalizeTelemetryTables(input: {
	tracesTable?: unknown;
	logsTable?: unknown;
	metricsTable?: unknown;
}): TelemetryTables {
	return {
		tracesTable: tableName(input.tracesTable, DEFAULT_TRACES_TABLE, CLICKHOUSE_TRACES_TABLE),
		logsTable: tableName(input.logsTable, DEFAULT_LOGS_TABLE, CLICKHOUSE_LOGS_TABLE),
		metricsTable: tableName(input.metricsTable, DEFAULT_METRICS_PREFIX, CLICKHOUSE_METRICS_TABLE),
	};
}

type TableConfig = { tracesTable?: string | null; logsTable?: string | null; metricsTable?: string | null };

/** The traces table a config reads. */
export function tracesTableOf(config?: TableConfig | null): string {
	const name = String(config?.tracesTable || "").trim();
	return TABLE_NAME.test(name) ? name : DEFAULT_TRACES_TABLE;
}

const NOT_IDENTIFIER_CHAR = "(?<![A-Za-z0-9_$])";
const NOT_IDENTIFIER_CHAR_AFTER = "(?![A-Za-z0-9_$])";
const METRIC_KINDS = ["gauge", "sum", "histogram", "exponential_histogram", "summary"];

/**
 * Point a read at the config's own telemetry tables. Every reader names the
 * default tables (`otel_traces`, `otel_logs`, `otel_metrics_<kind>`), and a
 * query is rewritten here, once, rather than at each of them. Only whole
 * identifiers are replaced, so `otel_traces_trace_id_ts` and the like are
 * left alone. A config on the defaults gets its query back unchanged.
 */
export function applyTelemetryTables(query: string, config?: TableConfig | null): string {
	if (!query || !config) return query;
	const swaps: [string, string][] = [];
	const traces = String(config.tracesTable || "").trim();
	const logs = String(config.logsTable || "").trim();
	const metrics = String(config.metricsTable || "").trim();
	if (traces && TABLE_NAME.test(traces) && traces !== DEFAULT_TRACES_TABLE) swaps.push([DEFAULT_TRACES_TABLE, traces]);
	if (logs && TABLE_NAME.test(logs) && logs !== DEFAULT_LOGS_TABLE) swaps.push([DEFAULT_LOGS_TABLE, logs]);
	if (metrics && TABLE_NAME.test(metrics) && metrics !== DEFAULT_METRICS_PREFIX) {
		for (const kind of METRIC_KINDS) swaps.push([`${DEFAULT_METRICS_PREFIX}_${kind}`, `${metrics}_${kind}`]);
	}
	if (!swaps.length) return query;
	const lookup = new Map(swaps);
	const pattern = new RegExp(
		`${NOT_IDENTIFIER_CHAR}(${swaps.map(([from]) => from).join("|")})${NOT_IDENTIFIER_CHAR_AFTER}`,
		"g"
	);
	return query.replace(pattern, (match) => lookup.get(match) || match);
}
