import { JWT } from "google-auth-library";
import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { CostRow, SpendResult, SpendSourceError, SpendWindow, cost, dayOf } from "../types";

// Google Cloud spend from the billing export in BigQuery: every service,
// including Vertex AI and Gemini, by project or by label. Google exposes no
// cost API of its own; the export table is the supported source, and a
// service account with BigQuery Job User on the project named in the table
// (the query runs there) and Data Viewer on the export dataset can read it.

const MAX_PAGES = 200;
/** How long BigQuery is asked to wait for the query, per request. */
export const BIGQUERY_WAIT_MS = 60_000;
/** The HTTP timeout: BigQuery's wait plus room for the response. */
export const BIGQUERY_HTTP_TIMEOUT_MS = BIGQUERY_WAIT_MS + 15_000;
/** jobs.getQueryResults polls before the sync gives up (about ten minutes of waiting). */
export const MAX_POLLS = 10;

type BigQueryRows = {
	jobReference?: { jobId?: string; location?: string };
	jobComplete?: boolean;
	pageToken?: string;
	rows?: { f: { v: unknown }[] }[];
	errors?: { message?: string }[];
};

/** The parts of a service account key file the export read needs. */
export function parseServiceAccount(json: string): { email: string; key: string; projectId: string } {
	let parsed: Record<string, unknown>;
	try {
		parsed = JSON.parse(json);
	} catch {
		throw new SpendSourceError("The service account key is not the JSON key file's contents.");
	}
	const email = String(parsed.client_email || "");
	const key = String(parsed.private_key || "");
	if (!email || !key) throw new SpendSourceError("The service account key needs client_email and private_key.");
	return { email, key, projectId: String(parsed.project_id || "") };
}

/** The SQL the export is read with: one row per day, service, project and label. */
export function billingExportQuery(table: string, labelKey: string): string {
	const label = labelKey
		? "(SELECT l.value FROM UNNEST(labels) AS l WHERE l.key = @label LIMIT 1)"
		: "NULL";
	return [
		"SELECT FORMAT_DATE('%F', DATE(usage_start_time)) AS day,",
		"  service.description AS service,",
		"  project.id AS project,",
		`  ${label} AS label,`,
		"  SUM(cost) + SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) AS c), 0)) AS amount,",
		"  ANY_VALUE(currency) AS currency",
		`FROM \`${table}\``,
		"WHERE DATE(usage_start_time) >= @start AND DATE(usage_start_time) < @end",
		"GROUP BY day, service, project, label",
		"ORDER BY day",
	].join("\n");
}

/** Reads the billing export for the window. `table` is project.dataset.table. */
export async function syncGcpBilling(
	serviceAccountJson: string,
	window: SpendWindow,
	o: { billingTable: string; labelKey?: string; bigQueryBase?: string; tokenFor?: (account: { email: string; key: string }) => Promise<string> } & NetworkPolicy
): Promise<SpendResult> {
	if (!serviceAccountJson) throw new SpendSourceError("Set the service account key.");
	const table = String(o.billingTable || "").trim().replace(/`/g, "");
	if (!/^[a-z][a-z0-9-]{4,29}\.[A-Za-z0-9_]+\.[A-Za-z0-9_*]+$/.test(table)) {
		throw new SpendSourceError("Set the billing export table as project.dataset.table.");
	}
	const account = parseServiceAccount(serviceAccountJson);
	const project = table.split(".")[0];
	const base = (o.bigQueryBase || "https://bigquery.googleapis.com").replace(/\/+$/, "");
	const labelKey = String(o.labelKey || "").trim();

	const token = await (o.tokenFor || googleAccessToken)(account).catch((error) => {
		throw new SpendSourceError(`Google sign-in failed for ${account.email}: ${(error as Error).message}`);
	});
	const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

	const body = {
		query: billingExportQuery(table, labelKey),
		useLegacySql: false,
		timeoutMs: BIGQUERY_WAIT_MS,
		maxResults: 10_000,
		parameterMode: "NAMED",
		queryParameters: [
			{ name: "start", parameterType: { type: "DATE" }, parameterValue: { value: dayOf(window.start) } },
			{ name: "end", parameterType: { type: "DATE" }, parameterValue: { value: dayOf(window.end) } },
			...(labelKey ? [{ name: "label", parameterType: { type: "STRING" }, parameterValue: { value: labelKey } }] : []),
		],
	};

	const costs: CostRow[] = [];
	const jobsUrl = `${base}/bigquery/v2/projects/${encodeURIComponent(project)}/queries`;
	let res = await gatewayJson<BigQueryRows>(jobsUrl, { method: "POST", headers, body: JSON.stringify(body) }, o, { timeoutMs: BIGQUERY_HTTP_TIMEOUT_MS }).catch(
		(error) => {
			throw new SpendSourceError(`Reading the billing export failed (needs BigQuery Job User and Data Viewer): ${(error as Error).message}`);
		}
	);
	// SHIELD: a query still running after BigQuery's wait comes back with
	// jobComplete false and no rows. That used to be read as "no spend" and
	// recorded as zero. Poll jobs.getQueryResults until the job is done, a
	// bounded number of times; a job that never finishes, or fails, fails the
	// sync with the reason, and nothing is written.
	for (let poll = 0; res.jobComplete === false; poll++) {
		if (res.errors?.length) throw new SpendSourceError(`BigQuery: ${res.errors.map((e) => e.message).join("; ")}`);
		const jobId = res.jobReference?.jobId;
		if (!jobId) throw new SpendSourceError("BigQuery did not finish the billing export query and returned no job to wait on; nothing was recorded.");
		if (poll >= MAX_POLLS) {
			throw new SpendSourceError(
				`BigQuery did not finish the billing export query (job ${jobId}) in ${Math.round((MAX_POLLS + 1) * BIGQUERY_WAIT_MS / 60_000)} minutes; nothing was recorded. Try again, or narrow the window.`
			);
		}
		const params = new URLSearchParams({ timeoutMs: String(BIGQUERY_WAIT_MS), maxResults: "10000", ...(res.jobReference?.location ? { location: res.jobReference.location } : {}) });
		res = await gatewayJson<BigQueryRows>(`${jobsUrl}/${encodeURIComponent(jobId)}?${params}`, { headers }, o, { timeoutMs: BIGQUERY_HTTP_TIMEOUT_MS }).catch((error) => {
			throw new SpendSourceError(`Waiting for the billing export query failed: ${(error as Error).message}`);
		});
	}
	for (let page = 0; page < MAX_PAGES; page++) {
		if (res.errors?.length) throw new SpendSourceError(`BigQuery: ${res.errors.map((e) => e.message).join("; ")}`);
		if (res.jobComplete === false) throw new SpendSourceError("BigQuery returned an unfinished page of the billing export; nothing was recorded.");
		for (const row of res.rows || []) {
			const [day, service, projectId, label, amount, currency] = row.f.map((cell) => (cell.v == null ? "" : String(cell.v)));
			const value = Number(amount) || 0;
			if (!value) continue;
			costs.push(
				cost({
					day,
					product: "Google Cloud",
					project: labelKey ? label || "(unlabelled)" : projectId,
					item: service,
					amount: value,
					currency: currency || "USD",
				})
			);
		}
		if (!res.pageToken || !res.jobReference?.jobId) break;
		const params = new URLSearchParams({ pageToken: res.pageToken, maxResults: "10000", ...(res.jobReference.location ? { location: res.jobReference.location } : {}) });
		res = await gatewayJson<BigQueryRows>(`${jobsUrl}/${encodeURIComponent(res.jobReference.jobId)}?${params}`, { headers }, o, { timeoutMs: BIGQUERY_HTTP_TIMEOUT_MS }).catch(
			(error) => {
				throw new SpendSourceError(`Reading the billing export failed: ${(error as Error).message}`);
			}
		);
	}
	return { costs, seats: [] };
}

/** A short-lived access token for the service account, scoped to reading BigQuery. */
async function googleAccessToken(account: { email: string; key: string }): Promise<string> {
	const client = new JWT({ email: account.email, key: account.key, scopes: ["https://www.googleapis.com/auth/bigquery.readonly"] });
	const { token } = await client.getAccessToken();
	if (!token) throw new Error("no token returned");
	return token;
}
