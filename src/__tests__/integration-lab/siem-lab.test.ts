/**
 * @jest-environment node
 */
// SIEM export against real receivers: Splunk Enterprise, Elasticsearch, a
// signature-checking webhook and a TLS syslog server, all from
// tests/integrations/siem (./lab.sh up). The production senders deliver, then
// check.mjs reads the events back through each product's own search API and
// validates them, so a pass means "indexed and searchable", not "HTTP 200".
//
// Skipped unless SIEM_LAB=1, so the ordinary suite never needs Docker:
//   SIEM_LAB=1 npx jest src/__tests__/integration-lab
import { execFile } from "child_process";
import { readFileSync } from "fs";
import path from "path";
import { promisify } from "util";
import { auditEventToOcsf, guardEventToOcsf, testEvent, type AuditRow, type GuardRow } from "@/lib/platform/siem/ocsf";
import { sendOnce, type ResolvedDestination } from "@/lib/platform/siem/senders";
import type { SecurityEvent } from "@/lib/platform/siem/types";

const LAB = path.resolve(__dirname, "../../../../../tests/integrations/siem");
const run = process.env.SIEM_LAB === "1" ? describe : describe.skip;
const exec = promisify(execFile);

// Self-hosted deployments may send to a private network; that is the switch
// the lab needs to reach localhost. The hosted edition ignores it.
const asEnv = (vars: Record<string, string>) => vars as unknown as NodeJS.ProcessEnv;
const deps = { env: asEnv({ SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true" }) };

function labEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const line of readFileSync(path.join(LAB, ".env"), "utf8").split("\n")) {
		const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
		if (m) env[m[1]] = m[2];
	}
	return env;
}

const CTX = { organisationId: "org_lab", projectId: "proj_lab", databaseConfigId: "cfg_lab", environment: "lab" };

/** One of each shape worth checking end to end: a finding, a guard decision, an audit entry. */
function events(run: string): SecurityEvent[] {
	const now = Date.now();
	const guard: GuardRow = {
		event_id: `lab-guard-${run}`,
		occurred_ms: now,
		ingested_s: Math.floor(now / 1000),
		action: "block",
		source: "coding_agent",
		client: "claude-code",
		target: "tool_input",
		kinds: "api_key",
		tool: "Bash",
		hook_event: "PreToolUse",
		guard_name: "shield360-guard",
		session_id: `lab-${run}`,
		model: "claude-sonnet",
		findings: JSON.stringify([{ kind: "api_key", masked: "key-...beef", fingerprint: "0123456789abcdef" }]),
		user_name: "lab-user",
		host_name: "lab-host",
		os_type: "linux",
		environment: "lab",
	} as GuardRow;
	const audit: AuditRow = {
		id: `lab-audit-${run}`,
		organisationId: CTX.organisationId,
		databaseConfigId: null,
		category: "auth",
		action: "auth.sign-in",
		outcome: "failed",
		actorType: "user",
		actorId: "user_lab",
		actorEmail: "lab@example.test",
		targetType: null,
		targetId: null,
		method: "POST",
		path: "/api/auth/callback/credentials",
		status: 401,
		ip: "203.0.113.7",
		userAgent: "lab",
		metadata: { reason: "invalid_credentials" },
		createdAt: new Date(now),
	} as AuditRow;
	return [testEvent(CTX, `lab-${run}`, now), guardEventToOcsf(guard, CTX), auditEventToOcsf(audit, CTX)];
}

async function check(expect: string, ids: string[]) {
	try {
		const { stdout } = await exec("node", [path.join(LAB, "check.mjs"), "--expect", expect, "--ids", ids.join(","), "--since", "1h", "--wait", "60", "--json"]);
		return JSON.parse(stdout)[0];
	} catch (err) {
		const out = (err as { stdout?: string }).stdout;
		if (out) return JSON.parse(out)[0];
		throw err;
	}
}

run("SIEM export lab (real receivers)", () => {
	jest.setTimeout(240_000);
	const runId = `${Date.now()}`;
	// Read in beforeAll: Jest runs a skipped describe's body too, and the
	// ordinary suite has no lab .env.
	let env: Record<string, string> = {};
	beforeAll(() => {
		env = labEnv();
	});

	const dest = (type: ResolvedDestination["type"], settings: Record<string, string>, secrets: Record<string, string>): ResolvedDestination => ({
		id: `lab-${type}-${runId}`,
		organisationId: CTX.organisationId,
		type,
		settings,
		secrets,
	});

	it("Splunk HEC: events are indexed and searchable as shield360:ocsf", async () => {
		const batch = events(`splunk-${runId}`);
		await sendOnce(dest("splunk_hec", { url: "http://localhost:8088", sourcetype: "shield360:ocsf" }, { token: env.SPLUNK_HEC_TOKEN }), batch, deps);
		const result = await check("splunk", batch.map((e) => e.id));
		expect(result.error).toBeUndefined();
		expect(result.missing).toEqual([]);
		expect(result.bad).toEqual([]);
	});

	it("Elastic: _bulk create lands with the event id as _id", async () => {
		const batch = events(`elastic-${runId}`);
		const d = dest("elastic", { url: "http://localhost:9200", index: env.ELASTIC_INDEX }, { apiKey: env.ELASTIC_API_KEY });
		await sendOnce(d, batch, deps);
		// A retry after a partial failure re-sends the batch. `create` with the
		// stable id makes Elasticsearch answer 409 for what it already has, which
		// the sender counts as delivered: no error, and no duplicate documents.
		await expect(sendOnce(d, batch, deps)).resolves.toBeUndefined();
		const result = await check("elastic", batch.map((e) => e.id));
		expect(result.missing).toEqual([]);
		expect(result.bad).toEqual([]);
		expect(result.count).toBe(batch.length);
	});

	it("Webhook: signed NDJSON is accepted and verifies", async () => {
		const batch = events(`webhook-${runId}`);
		await sendOnce(dest("webhook", { url: "http://localhost:8080/webhook" }, { signingSecret: env.WEBHOOK_SIGNING_SECRET }), batch, deps);
		const result = await check("webhook", batch.map((e) => e.id));
		expect(result.missing).toEqual([]);
		expect(result.bad).toEqual([]);
	});

	it("Webhook: a wrong signing secret is refused, not retried", async () => {
		const wrong = dest("webhook", { url: "http://localhost:8080/webhook" }, { signingSecret: "x".repeat(48) });
		await expect(sendOnce(wrong, events(`webhook-bad-${runId}`), deps)).rejects.toMatchObject({ status: 401, retryable: false });
	});

	it.each(["cef", "json"])("Syslog over TLS (%s): frames parse and carry the event id", async (format) => {
		const batch = events(`syslog-${format}-${runId}`);
		const ca = readFileSync(path.join(LAB, "certs/ca.crt"), "utf8");
		await sendOnce(dest("syslog", { host: "localhost", port: "6514", format, caCertificate: ca }, {}), batch, deps);
		const result = await check("syslog", batch.map((e) => e.id));
		expect(result.missing).toEqual([]);
		expect(result.bad).toEqual([]);
	});

	it("Syslog: a server certificate the configured CA did not sign is refused", async () => {
		const otherCa = readFileSync(path.join(LAB, "certs/server.crt"), "utf8");
		await expect(
			sendOnce(dest("syslog", { host: "localhost", port: "6514", format: "cef", caCertificate: otherCa }, {}), events(`syslog-badca-${runId}`), deps)
		).rejects.toBeDefined();
	});

	// Through `lab.sh tunnel`: the hosted edition's rules (https only, no
	// private networks, the switch ignored) against the public URL, which is
	// exactly the path a cloud Shield360 takes. Set SIEM_LAB_TUNNEL_URL to the
	// https URL `lab.sh tunnel` printed.
	const tunnel = process.env.SIEM_LAB_TUNNEL_URL;
	(tunnel ? it : it.skip)("through the tunnel with cloud rules: Splunk, Elastic and webhook all land", async () => {
		const cloud = { env: asEnv({ SHIELD360_EDITION: "cloud", SIEM_EXPORT_ALLOW_PRIVATE_NETWORK: "true" }) };
		const sent: Record<string, string[]> = {};
		const go = async (name: string, d: ResolvedDestination) => {
			const batch = events(`tunnel-${name}-${runId}`);
			await sendOnce(d, batch, cloud);
			sent[name] = batch.map((e) => e.id);
		};
		await go("splunk", dest("splunk_hec", { url: `${tunnel}/splunk`, sourcetype: "shield360:ocsf" }, { token: env.SPLUNK_HEC_TOKEN }));
		await go("elastic", dest("elastic", { url: `${tunnel}/elastic`, index: env.ELASTIC_INDEX }, { apiKey: env.ELASTIC_API_KEY }));
		await go("webhook", dest("webhook", { url: `${tunnel}/webhook` }, { signingSecret: env.WEBHOOK_SIGNING_SECRET }));
		for (const [name, ids] of Object.entries(sent)) {
			const result = await check(name, ids);
			expect({ name, missing: result.missing, bad: result.bad }).toEqual({ name, missing: [], bad: [] });
		}
	});

	it("without the self-hosted switch, localhost destinations are refused", async () => {
		await expect(
			sendOnce(dest("webhook", { url: "http://localhost:8080/webhook" }, { signingSecret: env.WEBHOOK_SIGNING_SECRET }), events(`ssrf-${runId}`), { env: asEnv({}) })
		).rejects.toBeDefined();
	});
});
