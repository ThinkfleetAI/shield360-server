import http from "http";
import https from "https";
import net from "net";
import type { LookupAddress } from "dns";
import type { TLSSocket } from "tls";
import type { LookupFn } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { MAX_BODY_BYTES, MAX_REDIRECTS, ProbeBlockedError, resolvePublic, urlProblem } from "@/lib/uptime/probe";
import { extractValues, fillTemplate, firstFailedAssertion, redact, StepInputError, type StepErrorCode, type StepResponse, type StepResult, type SyntheticStep } from "@/lib/uptime/steps";

// SHIELD: multi-step synthetics — runs a multi-step API check, with the
// same SSRF protection as a single uptime check (probe.ts):
//
// - every URL, after its {{variables}} are filled in, is checked by
//   urlProblem (scheme, port, credentials, blocked names, private IP
//   literals) before anything is sent;
// - every host is resolved here and every address checked (private,
//   loopback, link-local, metadata); the connection then goes to the address
//   that was checked, so a name cannot answer public for the check and
//   private for the connection (DNS rebinding);
// - redirects are followed by hand, at most five per step, each hop checked
//   the same way and resolved again; a redirect to another origin drops the
//   step's own headers (they may carry secrets) and 303 (or 301/302 after a
//   POST) turns into a body-less GET;
// - a response body is read up to 256 KiB, kept only in memory for the
//   step's assertions and extractions, and never stored or returned;
// - filled-in header values may not contain line breaks (no header
//   injection from an extracted value);
// - each step has its own timeout and the whole check a budget.
//
// Secret values are only ever written into header values and bodies; any
// text a result carries is passed through redact() with them and every
// extracted value, though a result carries only codes and numbers today.

export type StepRawResponse = { status: number; headers: Record<string, string>; location: string | null; body: string; certValidTo: Date | null };

export type StepRequestFn = (
	url: URL,
	options: { method: string; headers: Record<string, string>; body: string | null; timeoutMs: number; address: string; readBody: boolean }
) => Promise<StepRawResponse>;

export const USER_AGENT = "Shield360-Synthetics/1.0";

/** Node's http/https, connecting only to the checked address (SNI and Host stay the URL's). */
export const nodeStepRequest: StepRequestFn = (url, { method, headers, body, timeoutMs, address, readBody }) =>
	new Promise((resolve, reject) => {
		const family = net.isIP(address) === 6 ? 6 : 4;
		const pinned = (_host: string, options: unknown, callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void) => {
			if (options && typeof options === "object" && (options as { all?: boolean }).all) callback(null, [{ address, family }]);
			else callback(null, address, family);
		};
		const lib = url.protocol === "https:" ? https : http;
		const outgoing: Record<string, string> = { "User-Agent": USER_AGENT, Accept: "*/*", ...headers };
		if (body !== null) outgoing["Content-Length"] = String(Buffer.byteLength(body));
		const req = lib.request(url, { method, lookup: pinned as never, timeout: timeoutMs, headers: outgoing, agent: false }, (res) => {
			let certValidTo: Date | null = null;
			const socket = res.socket as TLSSocket;
			if (typeof socket?.getPeerCertificate === "function") {
				const cert = socket.getPeerCertificate();
				if (cert && cert.valid_to) {
					const date = new Date(cert.valid_to);
					certValidTo = Number.isNaN(date.getTime()) ? null : date;
				}
			}
			const resHeaders: Record<string, string> = {};
			for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) resHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v);
			const done = (text: string) => resolve({ status: res.statusCode || 0, headers: resHeaders, location: res.headers.location || null, body: text, certValidTo });
			if (!readBody) {
				res.resume();
				res.on("end", () => done(""));
				return;
			}
			const chunks: Buffer[] = [];
			let size = 0;
			res.on("data", (chunk: Buffer) => {
				if (size >= MAX_BODY_BYTES) return;
				size += chunk.length;
				chunks.push(chunk);
				if (size >= MAX_BODY_BYTES) {
					done(Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES).toString("utf8"));
					res.destroy();
				}
			});
			res.on("end", () => done(Buffer.concat(chunks).toString("utf8")));
			res.on("error", reject);
		});
		req.on("timeout", () => req.destroy(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })));
		req.on("error", reject);
		if (body !== null) req.write(body);
		req.end();
	});

export type SyntheticRunResult = {
	ok: boolean;
	/** The last step's status that ran. */
	statusCode: number | null;
	/** All steps together. */
	responseMs: number | null;
	error: StepErrorCode | null;
	/** The first step that failed, or null. */
	failedStep: number | null;
	certValidTo: Date | null;
	steps: StepResult[];
};

export type SyntheticDeps = { lookup?: LookupFn; request?: StepRequestFn; now?: () => number };

function stepError(err: unknown): StepErrorCode {
	if (err instanceof ProbeBlockedError) return err.code;
	if (err instanceof StepInputError) return err.code === "extraction" ? "extraction" : err.code === "budget" ? "budget" : "variable";
	const code = (err as { code?: string })?.code || "";
	if (code === "ETIMEDOUT" || /timed out/i.test((err as Error)?.message || "")) return "timeout";
	if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/i.test(code)) return "tls";
	if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "dns";
	return "connection";
}

const LINE_BREAK = /[\r\n\u0000]/;

/** A URL with its variables filled in: a URL that is only a variable is taken as it is, else values are URL-encoded. */
function stepUrl(step: SyntheticStep, variables: Record<string, string>): URL {
	const whole = /^\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\}$/.test(step.url.trim());
	const filled = fillTemplate(step.url, variables, {}, whole ? undefined : encodeURIComponent);
	const problem = urlProblem(filled);
	if (problem) throw new ProbeBlockedError(problem);
	return new URL(filled.trim());
}

const REDIRECTS = [301, 302, 303, 307, 308];

/** Runs the steps in order; the first that fails ends the check. Never throws. */
export async function runSyntheticCheck(steps: readonly SyntheticStep[], secrets: Readonly<Record<string, string>>, deps: SyntheticDeps = {}, budgetSeconds = 120): Promise<SyntheticRunResult> {
	const request = deps.request || nodeStepRequest;
	const clock = deps.now || (() => Date.now());
	const variables: Record<string, string> = {};
	const results: StepResult[] = [];
	const started = clock();
	let certValidTo: Date | null = null;
	let lastStatus: number | null = null;
	let failedStep: number | null = null;
	let error: StepErrorCode | null = null;

	for (let i = 0; i < steps.length; i++) {
		const step = steps[i];
		if (failedStep !== null) {
			results.push({ name: step.name, ok: false, statusCode: null, responseMs: null, error: null, skipped: true });
			continue;
		}
		const stepStarted = clock();
		let status: number | null = null;
		try {
			let url = stepUrl(step, variables);
			const origin = url.origin;
			let headers: Record<string, string> = {};
			for (const h of step.headers) {
				const value = fillTemplate(h.value, variables, secrets);
				if (LINE_BREAK.test(value)) throw new StepInputError("variable");
				headers[h.name] = value;
			}
			let body = step.body === null ? null : fillTemplate(step.body, variables, secrets);
			let method: string = step.method;
			const readBody = method !== "HEAD" && (step.extract.length > 0 || step.assert.some((a) => a.type === "json" || a.type === "body"));
			let res: StepRawResponse | null = null;
			for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
				const hopProblem = urlProblem(url.toString());
				if (hopProblem) throw new ProbeBlockedError(hopProblem);
				const [address] = await resolvePublic(url.hostname, deps.lookup);
				const stepLeft = step.timeoutSeconds * 1000 - (clock() - stepStarted);
				const totalLeft = budgetSeconds * 1000 - (clock() - started);
				if (totalLeft <= 0) throw new StepInputError("budget");
				const timeoutMs = Math.min(stepLeft, totalLeft);
				if (timeoutMs <= 0) throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
				res = await request(url, { method, headers, body, timeoutMs, address, readBody });
				if (hop === 0 || url.protocol === "https:") certValidTo = res.certValidTo ?? certValidTo;
				if (!step.followRedirects || !REDIRECTS.includes(res.status) || !res.location) break;
				if (hop === MAX_REDIRECTS) throw Object.assign(new Error("redirects"), { code: "REDIRECTS" });
				const next = new URL(res.location, url);
				// Another origin gets none of the step's own headers: they may carry a secret.
				if (next.origin !== origin) headers = {};
				if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
					method = "GET";
					body = null;
				}
				url = next;
			}
			if (!res) throw new Error("no response");
			status = res.status;
			lastStatus = res.status;
			const responseMs = clock() - stepStarted;
			const response: StepResponse = { status: res.status, headers: res.headers, body: res.body, responseMs };
			const failed = firstFailedAssertion(step.assert, response);
			if (failed !== -1) {
				const type = failed < step.assert.length ? step.assert[failed].type : "status";
				results.push({ name: step.name, ok: false, statusCode: res.status, responseMs, error: "assertion", failedAssertion: { index: failed, type } });
				failedStep = i;
				error = "assertion";
				continue;
			}
			Object.assign(variables, extractValues(step.extract, response));
			results.push({ name: step.name, ok: true, statusCode: res.status, responseMs, error: null });
		} catch (err) {
			const code = (err as { code?: string })?.code === "REDIRECTS" ? "redirects" : stepError(err);
			results.push({ name: step.name, ok: false, statusCode: status, responseMs: status !== null ? clock() - stepStarted : null, error: code });
			failedStep = i;
			error = code;
		}
	}
	// Belt and braces: a step name is the only free text in a result.
	const hidden = [...Object.values(secrets), ...Object.values(variables)];
	for (const r of results) r.name = redact(r.name, hidden);
	return { ok: failedStep === null, statusCode: lastStatus, responseMs: clock() - started, error, failedStep, certValidTo, steps: results };
}

