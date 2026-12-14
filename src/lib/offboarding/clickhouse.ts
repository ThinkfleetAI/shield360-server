import "server-only";

import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { adminConnectionForHost, platformClickHouseAdmin } from "@/lib/tenancy/clickhouse-admin";
import { createWriteStream } from "node:fs";
import { constructURL, parseQueryStringToObject } from "@/utils/parser";
import { openDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";

// ClickHouse, for work that spans a whole database rather than one report.
//
// Exports and deletions talk to ClickHouse directly rather than through the
// request-scoped collectors in lib/platform/common: they run without a session,
// read tables whole as a stream, and must say exactly which database they are
// on. Everything is kept to this module so the tests can replace it.

export type ClickHouseTarget = {
	host: string;
	port: string;
	database: string;
	username: string;
	password?: string | null;
	query?: string | null;
};

/** How long one statement may run: a large table streams for a while. */
const REQUEST_TIMEOUT_MS = 30 * 60_000;

function connect(target: ClickHouseTarget, database = target.database): ClickHouseClient {
	return createClient({
		url: constructURL(target.host, target.port),
		username: target.username,
		// SHIELD: a config's password is stored encrypted; opened only here.
		password: openDatabaseConfigPassword(target.password),
		database,
		http_headers: parseQueryStringToObject(target.query || ""),
		request_timeout: REQUEST_TIMEOUT_MS,
	});
}

export async function chRows<T>(target: ClickHouseTarget, query: string): Promise<T[]> {
	const client = connect(target);
	try {
		const result = await client.query({ query, format: "JSONEachRow" });
		return (await result.json()) as T[];
	} finally {
		await client.close();
	}
}

export async function chCommand(
	target: ClickHouseTarget,
	query: string,
	settings?: Record<string, string>
): Promise<void> {
	const client = connect(target);
	try {
		await client.command({ query, ...(settings ? { clickhouse_settings: settings as never } : {}) });
	} finally {
		await client.close();
	}
}

/**
 * Runs a SELECT and writes its rows to a file as JSON Lines, without holding
 * them in memory. Returns the number of rows and bytes written. Stops with an
 * error once `maxBytes` is passed, so a runaway table cannot fill the disk.
 */
export async function chStreamToFile(
	target: ClickHouseTarget,
	query: string,
	file: string,
	maxBytes: number
): Promise<{ rows: number; bytes: number }> {
	const client = connect(target);
	try {
		const { stream } = await client.exec({ query: `${query} FORMAT JSONEachRow` });
		const out = createWriteStream(file);
		let rows = 0;
		let bytes = 0;
		await new Promise<void>((resolve, reject) => {
			const fail = (err: Error) => {
				stream.destroy();
				out.destroy();
				reject(err);
			};
			stream.on("data", (chunk: Buffer) => {
				bytes += chunk.length;
				if (bytes > maxBytes) {
					fail(new Error("EXPORT_TOO_LARGE"));
					return;
				}
				for (let i = 0; i < chunk.length; i++) if (chunk[i] === 10) rows += 1;
				if (!out.write(chunk)) {
					stream.pause();
					out.once("drain", () => stream.resume());
				}
			});
			stream.on("error", fail);
			out.on("error", fail);
			stream.on("end", () => out.end(() => resolve()));
		});
		return { rows, bytes };
	} finally {
		await client.close();
	}
}

/**
 * The ClickHouse administrator of the platform server a tenant database is
 * on, or null when this deployment has none (self-hosted) or the server is
 * not one the platform administers. Only ever used to drop a tenant database
 * the platform itself created. SHIELD: plans — the paid or the free server.
 */
export function adminTarget(host?: string, port?: string | number): ClickHouseTarget | null {
	if (!process.env.INIT_DB_PASSWORD) return null;
	const admin =
		host === undefined ? platformClickHouseAdmin() : adminConnectionForHost(host, port ?? "8123");
	if (!admin) return null;
	return { host: admin.host, port: admin.port, database: "default", username: admin.username, password: admin.password };
}
