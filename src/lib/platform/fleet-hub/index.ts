import asaw from "@/utils/asaw";
import { jsonStringify } from "@/utils/json";
import { consoleLog } from "@/utils/log";
// SHIELD: reach the OpAMP server as the ingest pipeline does, at the
// configured address (SHIELD360_OPAMP_API_URL) with the API credential
// (OPAMP_API_TOKEN) when one is set. It used to be a fixed localhost address
// with no credential, so a split control service or a credential failed.
import { opampApiUrl, opampRequestHeaders } from "@/lib/platform/ingest/opamp";

const opampUrl = (path: string) => `${opampApiUrl()}${path}`;

export async function getAllAgents() {
	const [err, res]: any = await asaw(fetch(opampUrl("/api/agents"), {
		headers: opampRequestHeaders(),
		cache: 'no-store'
	}));

	if (err) {
		return {
			err
		};
	}

	const data = await res.json();

	return {
		data
	};
}

// SHIELD: failures come back as { err, status } instead of throwing. The
// OpAMP server answers errors in plain text ("Agent not found"), and parsing
// that as JSON threw, so the route failed and the detail page rendered blank.
export async function getAgentByInstanceId(
	id: string
): Promise<{ data?: unknown; err?: string; status?: number }> {
	const [err, res]: any = await asaw(fetch(opampUrl(`/api/agent?id=${encodeURIComponent(id)}`), {
		headers: opampRequestHeaders(),
		cache: "no-store"
	}));

	if (err || !res) {
		return { err: err?.message || "OpAMP server unreachable", status: 502 };
	}

	if (!res.ok) {
		const text = String(await res.text().catch(() => "")).trim();
		return { err: text || `OpAMP server answered ${res.status}`, status: res.status };
	}

	try {
		return { data: await res.json() };
	} catch {
		return { err: "OpAMP server returned a response that is not JSON", status: 502 };
	}
}

export async function updateAgentConfig(id: string, config: string) {
	const [err, res]: any = await asaw(fetch(opampUrl("/api/agent/config"), {
		method: "POST",
		headers: opampRequestHeaders(),
		body: jsonStringify({
			id,
			config,
		}),
	}));

	if (err) {
		consoleLog(err);
		return {
			err: err.message || "Failed to save configuration",
			status: 500
		};
	}

	// Check for HTTP error responses
	if (!res.ok) {
		const errorText = await res.text();
		return {
			err: errorText || `HTTP ${res.status}: ${res.statusText}`,
			status: res.status
		};
	}

	await new Promise(resolve => setTimeout(resolve, 2000));

	return {
		data: res
	};
}

export async function updateTlsConnection(id: string, tls_min: string) {
	const [err, res]: any = await asaw(fetch(opampUrl("/api/agent/connection"), {
		method: "POST",
		headers: opampRequestHeaders(),
		body: jsonStringify({
			id,
			tls_min,
		}),
	}));

	if (err) {
		return {
			err
		};
	}

	return {
		data: res
	};
}