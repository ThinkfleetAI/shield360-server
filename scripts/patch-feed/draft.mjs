#!/usr/bin/env node
// Drafts a virtual patch for an advisory with Claude (lib/security/patch-feed/draft.ts).
//
//   node scripts/patch-feed/draft.mjs --cve CVE-2026-12345 (--description "..." | --description-file advisory.txt)
//        [--poc request.txt] [--out draft.json] [--budget 1ms]
//
// Writes a draft { draft: true, cve, model, generatedAt, notes, requestShaped,
// edgePack, sdkRule, packTests } and runs the same Edge pack tests sign.mjs
// runs. Drafts are monitor-first and are never signed here: review the draft,
// move the pack and rule into a feed body, then sign it with sign.mjs.
//
// The API key is read from ANTHROPIC_API_KEY by the Anthropic SDK and never
// printed. Credentials in the PoC request are redacted before it is sent.
// Exit status: 0 the draft passed its checks, 1 it was written but needs work
// (or the model refused), 2 bad input.

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { loadClientModule, runPackTests } from "./pack-gate.mjs";

const draftModule = () => loadClientModule("src/lib/security/patch-feed/draft.ts");

function parseArgs(argv) {
	const out = {};
	for (let i = 0; i < argv.length; i += 2) {
		const key = argv[i];
		const value = argv[i + 1];
		if (!key?.startsWith("--") || value === undefined) return null;
		out[key.slice(2)] = value;
	}
	return out;
}

function defaultClient() {
	const require = createRequire(import.meta.url);
	const { default: Anthropic } = require("@anthropic-ai/sdk");
	return new Anthropic();
}

/** The model's answer text, or throws (a refusal names its category, never the request). */
async function askModel(client, model, system, brief, schema) {
	const stream = client.beta.messages.stream({
		model,
		max_tokens: 16000,
		betas: ["server-side-fallback-2026-07-01"],
		fallbacks: "default",
		thinking: { type: "adaptive" },
		output_config: { effort: "high", format: { type: "json_schema", schema } },
		system,
		messages: [{ role: "user", content: brief }],
	});
	const message = await stream.finalMessage();
	if (message.stop_reason === "refusal") throw new Error(`the model declined (${message.stop_details?.category ?? "no category"})`);
	if (message.stop_reason === "max_tokens") throw new Error("the answer was cut off");
	const text = message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
	return { text, model: message.model };
}

/**
 * Drafts a patch. Returns { status, draft, outPath, messages }. `client` is an
 * Anthropic client (tests pass a stand-in); `env` reaches the pack tests.
 */
export async function runDraft(argv, { client, env = process.env, now = () => new Date() } = {}) {
	const messages = [];
	const args = parseArgs(argv);
	if (!args || !args.cve || (!args.description && !args["description-file"])) {
		return { status: 2, messages: ["usage: node scripts/patch-feed/draft.mjs --cve CVE-YYYY-NNNN (--description TEXT | --description-file FILE) [--poc FILE] [--out FILE] [--budget 1ms]"] };
	}
	const mod = draftModule();
	const description = args.description ?? readFileSync(args["description-file"], "utf8");
	const poc = args.poc ? readFileSync(args.poc, "utf8") : undefined;
	let brief;
	try {
		brief = mod.draftBrief({ cve: args.cve, description, poc }, randomBytes(12).toString("hex"));
	} catch (error) {
		return { status: 2, messages: [`draft: ${error.message}`] };
	}
	const outPath = args.out ?? `${args.cve.toLowerCase()}.draft.json`;
	let answer;
	try {
		answer = await askModel(client ?? defaultClient(), mod.DRAFT_MODEL, mod.DRAFT_SYSTEM, brief, mod.DRAFT_SCHEMA);
	} catch (error) {
		return { status: 1, messages: [`draft: ${error instanceof Error ? error.message : "the model call failed"}`] };
	}
	const parsed = mod.parseDraft(answer.text, args.cve);
	if (!parsed.ok) {
		writeFileSync(outPath, `${JSON.stringify({ draft: true, cve: args.cve, model: answer.model, generatedAt: now().toISOString(), refused: parsed.error, answer: answer.text }, null, 2)}\n`);
		return { status: 1, outPath, messages: [`The model's draft did not pass the feed checks (${parsed.error}); its answer is in ${outPath} for reference.`] };
	}
	const draft = { draft: true, model: answer.model, generatedAt: now().toISOString(), ...parsed.draft, packTests: null };
	let status = 0;
	if (draft.edgePack) {
		const run = runPackTests([draft.edgePack], { budget: args.budget, env });
		draft.packTests = run.report;
		if (run.output) messages.push(run.output);
		if (!run.ok) {
			status = 1;
			messages.push("The Edge pack tests did not pass: fix the pack before it goes into a feed.");
		}
	} else {
		messages.push("No Edge pack: the model judged the issue not request-shaped (see notes).");
	}
	writeFileSync(outPath, `${JSON.stringify(draft, null, 2)}\n`);
	messages.push(`Draft written to ${outPath}. Review then sign: drafts are never signed automatically (scripts/patch-feed/sign.mjs).`);
	return { status, draft, outPath, messages };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	runDraft(process.argv.slice(2))
		.then((res) => {
			for (const m of res.messages) console.error(m);
			process.exit(res.status);
		})
		.catch((error) => {
			console.error(`draft: ${error instanceof Error ? error.message : error}`);
			process.exit(1);
		});
}
