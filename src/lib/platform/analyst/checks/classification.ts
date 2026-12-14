import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { parseEvidence } from "../findings";
import {
	isClassifiableDomain,
	isKnownAiApp,
	isKnownAiDomain,
	isKnownInstalledApp,
	isKnownMcpServer,
	isPlatformHost,
	isSharedInfrastructure,
	normaliseDomain,
	platformHosts,
} from "../classify/catalogue";
import { installedApps, newApps, newDomains, newMcpServers } from "../classify/data";
import { classifyByHints, registrableDomain, type Candidate, type HintVerdict } from "../classify/hints";
import { classifyAmbiguous, MAX_AMBIGUOUS_PER_SCAN } from "../classify/model";
import { catalogMemory, rememberScreened } from "../classify/overrides";
import type { AiCategory, CatalogKind, ClassificationEvidence, FindingConfidence } from "../types";
import type { CheckContext, CheckDefinition, CheckHit, CheckWindow } from "./types";

// Unknown-AI classification: names first seen this week that the AI catalogue
// does not know — website domains, desktop applications and MCP servers —
// judged by deterministic hints first and, for the ones the hints cannot
// decide, by the model (classify/model.ts). A finding is raised only for
// what is likely AI; a reviewer approves it into the environment's catalogue
// or rejects it, and either way it is not suggested again. Shared front-end
// infrastructure is never suggested, and nor is anything already catalogued.
//
// SHIELD: installed applications too (installed_app): every app collectors
// reported that no catalog names, once per fleet by identifier. One with AI
// libraries, SDKs or models found inside it is likely AI built in (the
// bundled_ai hint); the rest are judged by name and identifier like any app.
// A reviewer decides AI tool, AI built in, or not AI, and the decision
// reaches collectors in their policy's AI catalog.

const WINDOW_DAYS = 30;
const MANY_PEOPLE = 5;

export type Classified = Candidate & {
	vendor: string;
	category: AiCategory;
	confidence: FindingConfidence;
	hints: string[];
	source: "rules" | "analyst";
};

export type ClassificationData = Record<CatalogKind, Classified[] | { error: string }>;

/** Mailbox providers anyone may use: a member's address there says nothing about the organisation's own sites. */
export const PUBLIC_MAIL_DOMAINS: ReadonlySet<string> = new Set([
	"gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com", "icloud.com", "me.com",
	"mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.net", "mail.com", "zoho.com", "yandex.com", "fastmail.com", "hey.com",
]);

/** The registrable domains of the organisation's own addresses (members' and its machines' users'), without public mailbox providers. */
export function ownEmailDomains(addresses: (string | null | undefined)[]): Set<string> {
	const out = new Set<string>();
	for (const address of addresses) {
		const at = (address || "").trim().toLowerCase().lastIndexOf("@");
		if (at < 0) continue;
		const domain = registrableDomain(normaliseDomain(address!.trim().slice(at + 1)));
		if (domain.includes(".") && isClassifiableDomain(domain) && !PUBLIC_MAIL_DOMAINS.has(domain)) out.add(domain);
	}
	return out;
}

/** Whether a name is worth classifying at all: not catalogued, not shared infrastructure, not Shield360's or the organisation's own, not already decided. */
export function isCandidate(
	candidate: Candidate,
	excluded: (kind: CatalogKind, name: string) => boolean,
	ownHosts: readonly string[] = platformHosts(),
	orgDomains: ReadonlySet<string> = new Set()
): boolean {
	if (!candidate.name.trim() || excluded(candidate.kind, candidate.name)) return false;
	if (candidate.kind === "domain") {
		// A company's own sites are not shadow AI, whatever they are called.
		if (orgDomains.has(registrableDomain(normaliseDomain(candidate.name)))) return false;
		return isClassifiableDomain(candidate.name) && !isSharedInfrastructure(candidate.name) && !isPlatformHost(candidate.name, ownHosts) && !isKnownAiDomain(candidate.name);
	}
	if (candidate.kind === "app") return !isKnownAiApp(candidate.name);
	// SHIELD: an installed app the catalogue names by identifier, or by the name it gives itself.
	if (candidate.kind === "installed_app") return !isKnownInstalledApp(candidate.name) && !isKnownAiApp(candidate.displayName || "");
	return !isKnownMcpServer(candidate.name);
}

const byWeight = (a: Candidate, b: Candidate) => b.people - a.people || b.machines - a.machines || b.activity - a.activity || a.name.localeCompare(b.name);

/** The candidates' verdicts: the hints', then the model's for up to MAX_AMBIGUOUS_PER_SCAN of the ambiguous ones. */
export async function classifyCandidates(
	ctx: Pick<CheckContext, "organisationId" | "databaseConfigId" | "now" | "allowModel">,
	candidates: Candidate[]
): Promise<{ likely: Classified[]; screened: Candidate[] }> {
	const likely: Classified[] = [];
	const ambiguous: Candidate[] = [];
	for (const candidate of candidates) {
		const hint: HintVerdict = classifyByHints(candidate);
		if (hint.verdict === "ai") likely.push({ ...candidate, vendor: hint.vendor, category: hint.category, confidence: hint.confidence, hints: hint.hints, source: "rules" });
		else if (hint.verdict === "ambiguous") ambiguous.push(candidate);
	}
	const asked = [...ambiguous].sort(byWeight).slice(0, MAX_AMBIGUOUS_PER_SCAN);
	// SHIELD: AI analyst on demand — a scheduled scan asks the model only with automatic runs on.
	const answers = ctx.allowModel === false ? null : await classifyAmbiguous(ctx, asked, ctx.now);
	const screened: Candidate[] = [];
	if (answers) {
		asked.forEach((candidate, i) => {
			const answer = answers.get(i + 1);
			if (!answer) return;
			const hint = classifyByHints(candidate);
			// A name with only its .ai ending to go on is raised only when the model is reasonably sure.
			const tldOnly = hint.hints.length === 1 && hint.hints[0] === "ai_tld";
			if (!answer.ai || (tldOnly && answer.confidence === "low")) {
				screened.push(candidate);
				return;
			}
			likely.push({
				...candidate,
				vendor: answer.vendor || hint.vendor,
				category: answer.category,
				confidence: answer.confidence,
				hints: ["analyst"],
				source: "analyst",
			});
		});
	}
	return { likely, screened };
}

/** The environment's own ClickHouse host, which its machines may well reach: never a suggestion. */
async function environmentHost(databaseConfigId: string): Promise<string | null> {
	try {
		const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { host: true } });
		return config?.host ?? null;
	} catch {
		return null;
	}
}

/** A finding the rules raised on a .ai ending alone, before that stopped being enough: not carried. */
const isTldOnlyRuling = (c: Classified) => c.source === "rules" && c.hints.length === 1 && c.hints[0] === "ai_tld";

/** The organisation members' addresses, and the user names its enrolled machines report (often addresses). */
async function organisationAddresses(organisationId: string, databaseConfigId: string): Promise<string[]> {
	// Each read on its own: one failing still leaves the other's addresses.
	const attempt = async <T>(read: () => Promise<T[]>): Promise<T[]> => {
		try {
			return (await read()) ?? [];
		} catch {
			return [];
		}
	};
	const [members, devices] = await Promise.all([
		attempt(() => prisma.organisationUser.findMany({ where: { organisationId }, select: { user: { select: { email: true } } }, take: 5_000 })),
		attempt(() => prisma.collectorDevice.findMany({ where: { databaseConfigId }, select: { username: true }, take: 5_000 })),
	]);
	return [...members.map((m) => m.user?.email ?? ""), ...devices.map((d) => d.username)];
}

async function loadAll(ctx: CheckContext, window: CheckWindow): Promise<ClassificationData> {
	const memory = await catalogMemory(ctx.databaseConfigId, ctx.now);
	const own = platformHosts(process.env, [await environmentHost(ctx.databaseConfigId)]);
	const orgDomains = ownEmailDomains(await organisationAddresses(ctx.organisationId, ctx.databaseConfigId));
	const reads: [CatalogKind, () => Promise<Candidate[]>][] = [
		["domain", () => newDomains(ctx.databaseConfigId, window)],
		["app", () => newApps(ctx.databaseConfigId, window)],
		["mcp_server", () => newMcpServers(ctx.databaseConfigId, window)],
		// SHIELD: every installed app no catalog names.
		["installed_app", () => installedApps(ctx.databaseConfigId, window)],
	];
	const settled = await Promise.allSettled(reads.map(([, read]) => read()));
	const out = {} as ClassificationData;
	const candidates: Candidate[] = [];
	settled.forEach((result, i) => {
		const kind = reads[i][0];
		if (result.status === "rejected") out[kind] = { error: result.reason instanceof Error ? result.reason.message : "error" };
		else candidates.push(...result.value.filter((c) => isCandidate(c, memory.isExcluded, own, orgDomains)));
	});
	const { likely, screened } = await classifyCandidates(ctx, candidates);
	if (screened.length) await rememberScreened(ctx.organisationId, ctx.databaseConfigId, screened);
	// A name stops being new after a week; its finding stays open until someone decides it.
	const carried = (await openClassifications(ctx.databaseConfigId)).filter(
		(c) => isCandidate(c, memory.isExcluded, own, orgDomains) && !isTldOnlyRuling(c) && !likely.some((l) => l.kind === c.kind && l.name.toLowerCase() === c.name.toLowerCase())
	);
	for (const [kind] of reads) if (!out[kind]) out[kind] = [...likely, ...carried].filter((c) => c.kind === kind);
	return out;
}

/** The open classification findings' verdicts, as they were found. */
async function openClassifications(databaseConfigId: string): Promise<Classified[]> {
	const rows = await prisma.analystFinding.findMany({
		where: { databaseConfigId, kind: "classification", sourceType: "check", status: { in: ["new", "acknowledged"] } },
		select: { evidence: true },
		take: 500,
	});
	const out: Classified[] = [];
	for (const row of rows) {
		const c = parseEvidence(row.evidence).classification;
		if (!c) continue;
		out.push({
			kind: c.subjectKind,
			name: c.name,
			activity: c.activity,
			people: c.people,
			machines: c.machines,
			firstSeen: c.firstSeen,
			apiPaths: 0,
			...(c.displayName ? { displayName: c.displayName } : {}),
			...(c.signatures?.length ? { signatures: c.signatures } : {}),
			vendor: c.vendor,
			category: c.category,
			confidence: c.confidence,
			hints: c.hints,
			source: c.source,
		});
	}
	return out;
}

const memoClassification = (ctx: CheckContext, window: CheckWindow) => ctx.memo(`classification:${window.start.getTime()}`, () => loadAll(ctx, window));

export function classificationHits(items: Classified[]): CheckHit[] {
	const m = getMessage();
	return items.map((item): CheckHit => {
		const classification: ClassificationEvidence = {
			subjectKind: item.kind,
			name: item.name,
			likelyAi: true,
			vendor: item.vendor,
			category: item.category,
			confidence: item.confidence,
			hints: item.hints,
			source: item.source,
			decision: null,
			activity: item.activity,
			people: item.people,
			machines: item.machines,
			firstSeen: item.firstSeen,
			...(item.displayName ? { displayName: item.displayName } : {}),
			...(item.signatures?.length ? { signatures: item.signatures } : {}),
		};
		return {
			subjectKey: `${item.kind}|${item.name.toLowerCase()}`,
			severity: item.people >= MANY_PEOPLE ? "warning" : "info",
			confidence: item.confidence,
			render: (p) => {
				// SHIELD: an installed app is shown by its own name, with its identifier.
				const name = p.text(item.kind === "installed_app" && item.displayName ? `${item.displayName} (${item.name})` : item.name);
				return {
					title: m.ANALYST_CLASSIFY_TITLE(item.kind, name, m.ANALYST_AI_CATEGORY_LABELS[item.category] ?? item.category),
					summary: m.ANALYST_CLASSIFY_SUMMARY({
						kind: item.kind,
						name,
						vendor: item.vendor,
						category: m.ANALYST_AI_CATEGORY_LABELS[item.category] ?? item.category,
						activity: item.activity,
						people: item.people,
						machines: item.machines,
						firstSeen: item.firstSeen.slice(0, 10),
						hints: item.hints.map((h) => m.ANALYST_CLASSIFY_HINT_LABELS[h] ?? h),
						source: item.source,
						signatures: item.signatures ?? [],
					}),
				};
			},
			counts: [
				...(item.kind === "installed_app"
					? []
					: [{ label: m.ANALYST_CLASSIFY_ACTIVITY_LABELS[item.kind], value: Math.round(item.kind === "app" ? item.activity / 60 : item.activity) }]),
				...(item.kind === "mcp_server" ? [] : [{ label: m.ANALYST_CHECK_COUNT_PEOPLE, value: item.people }]),
				{ label: m.ANALYST_CHECK_COUNT_MACHINES, value: item.machines },
			],
			assumptions: [item.kind === "installed_app" ? m.ANALYST_CLASSIFY_ASSUMPTION_INSTALLED : m.ANALYST_CLASSIFY_ASSUMPTION],
			classification,
			fingerprint: `${item.vendor}|${item.category}`,
		};
	});
}

const definition = (id: string, kind: CatalogKind, href: string): CheckDefinition<ClassificationData> => ({
	id,
	kind: "classification",
	severity: "info",
	windowDays: WINDOW_DAYS,
	links: () => [{ label: getMessage().ANALYST_CHECK_LINK_INVENTORY, href }],
	load: async (ctx, window) => {
		const data = await memoClassification(ctx, window);
		const mine = data[kind];
		// One read failing fails only its own check: the others' findings stand.
		if (!Array.isArray(mine)) throw new Error(mine.error);
		return data;
	},
	evaluate: (data) => {
		const mine = data[kind];
		return Array.isArray(mine) ? classificationHits(mine) : [];
	},
});

export const CLASSIFICATION_CHECKS: CheckDefinition<ClassificationData>[] = [
	definition("unknown_ai_domain", "domain", "/visibility?tab=websites"),
	definition("unknown_ai_app", "app", "/compliance/ai-inventory"),
	definition("unknown_mcp_server", "mcp_server", "/compliance/ai-inventory"),
	// SHIELD: installed apps no catalog names.
	definition("unknown_installed_app", "installed_app", "/compliance/ai-inventory"),
];
