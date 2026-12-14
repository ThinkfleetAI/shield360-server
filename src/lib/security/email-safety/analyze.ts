import getMessage from "@/constants/messages";
import { FREEMAIL_DOMAINS, allBrandDomains, hostIsUnder, lookalikeOf, registrableDomain } from "./domains";
import { attachmentSignals, contentSignals, senderSignals } from "./content";
import { analyzeLinks, type LinkContext, type ParsedLink } from "./links";
import type { DomainAge, Expansion } from "./lookups";
import { signal } from "./signal";
import {
	SEVERITY_RANK,
	type AiAssist,
	type EmailAnalysis,
	type EmailInput,
	type EmailVerdict,
	type LinkCheck,
	type LinkInput,
	type LinkResult,
	type Signal,
} from "./types";

// SHIELD: email safety — one email in, one verdict out.
//
//   1. links: static checks (links.ts), then reputation against the
//      environment's threat intel, domain age (RDAP) and, where the
//      organization opted in, safe expansion of the redirect chain and a
//      read of the landing page (lookups.ts). Lookups only ever see a host,
//      or an address with its query and fragment stripped.
//   2. attachments, sender and account-takeover lures (content.ts), with
//      social-engineering language as supporting evidence.
//   3. the verdict from the findings alone (THRESHOLDS), then the AI
//      assist, which may raise it one step and never lowers it.

/** Score and severity thresholds for the deterministic verdict. */
export const THRESHOLDS = {
	/** Score from which an email is "likely social engineering" (a critical finding is too). */
	likely: 60,
	/** Score from which it is "suspicious" (a high finding is too). */
	suspicious: 25,
	/** The assist raises a step only at or above this confidence... */
	aiConfidence: 0.8,
	/** ...and only when the checks already scored at least this. */
	aiMinScore: 15,
} as const;

const NEW_DOMAIN_HIGH_DAYS = 7;
const NEW_DOMAIN_DAYS = 30;
const MAX_LOOKUP_LINKS = 10;
const REPUTATION_MALICIOUS = 70;

export type ReputationHit = { source: string; confidence: number };

export type AnalyzeDeps = {
	/** Threat intel for hosts, stripped addresses and hashes. */
	reputation: (values: string[]) => Promise<Map<string, ReputationHit>>;
	/** Absent when domain-age lookups are off. */
	domainAge?: (domain: string) => Promise<DomainAge>;
	/** Absent when link expansion is off. */
	expand?: (stripped: string) => Promise<Expansion>;
	/** Absent when the AI assist is off. */
	assist?: (email: EmailInput, signals: Signal[], links: LinkResult[]) => Promise<AiAssist>;
};

export type AnalyzeContext = LinkContext & { firstTimeSender: boolean };

const topOf = (signals: Signal[]) => [...signals].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.points - a.points)[0];

function knownHost(host: string, ctx: LinkContext) {
	return [...ctx.orgDomains, ...ctx.protectedDomains, ...allBrandDomains()].some((d) => hostIsUnder(host, registrableDomain(d)));
}

type Enriched = { parsed: ParsedLink; signals: Signal[]; result: LinkResult };

async function enrichLink(link: ParsedLink, ctx: LinkContext, deps: AnalyzeDeps, allowLookups: boolean): Promise<Enriched> {
	const m = getMessage();
	const S = m.EMAIL_SIGNAL;
	const signals = [...link.signals];
	const checks = { reputation: false, age: false, expansion: false };
	let ageDays: number | undefined;
	let finalHost: string | undefined;
	let unchecked: string | null = null;
	const web = link.scheme === "http" || link.scheme === "https";
	const known = web && !!link.host && knownHost(link.host, ctx);

	if (web && link.host) {
		const values = [link.host, link.domain, link.stripped].filter(Boolean);
		try {
			const hits = await deps.reputation(values);
			checks.reputation = true;
			const hit = values.map((v) => hits.get(v)).find(Boolean);
			if (hit) signals.push(signal("link_reputation", hit.confidence >= REPUTATION_MALICIOUS ? "critical" : "high", S.link_reputation(link.domain, hit.source), "dont_click", link.index));
		} catch {
			checks.reputation = false;
		}
	}
	if (web && link.domain && !known && allowLookups && deps.domainAge && !link.isShortener) {
		const age = await deps.domainAge(link.domain);
		if (age.ageDays !== null) {
			checks.age = true;
			ageDays = age.ageDays;
			if (age.ageDays <= NEW_DOMAIN_HIGH_DAYS) signals.push(signal("link_new_domain", "high", S.link_new_domain(link.domain, age.ageDays), "dont_click", link.index));
			else if (age.ageDays <= NEW_DOMAIN_DAYS) signals.push(signal("link_new_domain", "medium", S.link_new_domain(link.domain, age.ageDays), "dont_click", link.index));
		}
	}
	// Every unknown web link is worth following: a clean-looking address can still land on a harvest page.
	const wantsExpansion = web && !known;
	if (wantsExpansion && allowLookups && deps.expand) {
		const expanded = await deps.expand(link.stripped);
		if (expanded.page) {
			checks.expansion = true;
			const page = expanded.page;
			finalHost = page.finalHost;
			const finalDomain = registrableDomain(page.finalHost);
			if (finalDomain && finalDomain !== link.domain) {
				signals.push(signal("link_redirects_elsewhere", link.isShortener ? "low" : "medium", S.link_redirects_elsewhere(link.domain, finalDomain), "dont_click", link.index));
				const look = knownHost(page.finalHost, ctx) ? null : lookalikeOf(finalDomain, [...ctx.orgDomains, ...ctx.protectedDomains, ...allBrandDomains()]);
				if (look) signals.push(signal("link_lookalike", "high", S.link_lookalike(finalDomain, look.of), "dont_click", link.index));
				try {
					const hits = await deps.reputation([page.finalHost, finalDomain]);
					const hit = hits.get(page.finalHost) ?? hits.get(finalDomain);
					if (hit) signals.push(signal("link_reputation", hit.confidence >= REPUTATION_MALICIOUS ? "critical" : "high", S.link_reputation(finalDomain, hit.source), "dont_click", link.index));
				} catch {
					// Reputation is best effort here; the first lookup already recorded whether it ran.
				}
				if (deps.domainAge && !knownHost(page.finalHost, ctx)) {
					const age = await deps.domainAge(finalDomain);
					if (age.ageDays !== null) {
						checks.age = true;
						ageDays = age.ageDays;
						if (age.ageDays <= NEW_DOMAIN_DAYS) signals.push(signal("link_new_domain", age.ageDays <= NEW_DOMAIN_HIGH_DAYS ? "high" : "medium", S.link_new_domain(finalDomain, age.ageDays), "dont_click", link.index));
					}
				}
			}
			const crossPost = page.formHosts.find((h) => registrableDomain(h) !== finalDomain);
			if (page.impersonates && (page.asksPassword || crossPost)) {
				signals.push(signal("link_credential_page", "critical", S.link_credential_page(page.impersonates, page.finalHost), "dont_click", link.index));
			} else if (page.asksPassword && crossPost) {
				signals.push(signal("link_credential_page", "critical", S.link_credential_page_generic(page.finalHost, crossPost), "dont_click", link.index));
			} else if (page.impersonates) {
				signals.push(signal("link_credential_page", "high", S.link_impersonates(page.impersonates, page.finalHost), "dont_click", link.index));
			}
		} else if (link.isShortener) {
			unchecked = m.EMAIL_LINK_UNCHECKED(expanded.failure || "unreachable");
		}
	} else if (link.isShortener && !known) {
		unchecked = allowLookups ? m.EMAIL_LINK_EXPANSION_OFF : m.EMAIL_LINK_TOO_MANY;
	}
	if (unchecked && link.isShortener) signals.push(signal("link_shortener", "low", S.link_shortener(link.domain), "dont_click", link.index));

	const mine = signals.filter((s) => s.link === link.index);
	const top = topOf(mine);
	const status = top && top.severity === "critical" ? "malicious" : top && SEVERITY_RANK[top.severity] >= SEVERITY_RANK.medium ? "suspicious" : unchecked ? "unchecked" : top && SEVERITY_RANK[top.severity] >= SEVERITY_RANK.low ? "suspicious" : "safe";
	const reason = unchecked && (!top || SEVERITY_RANK[top.severity] < SEVERITY_RANK.medium) ? unchecked : top ? top.text : checks.reputation ? m.EMAIL_LINK_SAFE : m.EMAIL_LINK_NOTHING_FOUND;
	return {
		parsed: link,
		signals,
		result: {
			index: link.index,
			display: link.display,
			host: link.host,
			domain: link.domain,
			source: link.source,
			status,
			reason,
			action: status === "safe" ? "none" : top?.action ?? "dont_click",
			...(finalHost ? { finalHost } : {}),
			...(ageDays !== undefined ? { ageDays } : {}),
			...(link.shown && link.shown !== link.domain ? { shown: link.shown } : {}),
			checks,
		},
	};
}

/** The verdict from the findings alone. */
export function deterministicVerdict(signals: Signal[]): { verdict: EmailVerdict; score: number } {
	const score = Math.min(100, signals.reduce((sum, s) => sum + s.points, 0));
	const worst = signals.reduce((w, s) => Math.max(w, SEVERITY_RANK[s.severity]), 0);
	if (worst >= SEVERITY_RANK.critical || score >= THRESHOLDS.likely) return { verdict: "likely_social_engineering", score };
	if (worst >= SEVERITY_RANK.high || score >= THRESHOLDS.suspicious) return { verdict: "suspicious", score };
	return { verdict: "safe", score };
}

/** The AI's effect: up one step at most, never down, and only on evidence. */
export function combineWithAssist(base: { verdict: EmailVerdict; score: number }, ai: AiAssist): { verdict: EmailVerdict; raised: boolean } {
	if (ai.status !== "ok" || ai.tactic === "none" || ai.confidence < THRESHOLDS.aiConfidence || base.score < THRESHOLDS.aiMinScore) return { verdict: base.verdict, raised: false };
	if (base.verdict === "safe") return { verdict: "suspicious", raised: true };
	if (base.verdict === "suspicious") return { verdict: "likely_social_engineering", raised: true };
	return { verdict: base.verdict, raised: false };
}

/** The most dangerous finding, in one sentence. */
export function headlineFor(signals: Signal[], links: LinkResult[], verdict: EmailVerdict): string {
	const m = getMessage();
	const top = topOf(signals);
	if (!top || verdict === "safe") return top && SEVERITY_RANK[top.severity] >= SEVERITY_RANK.medium ? top.text : m.EMAIL_HEADLINE_SAFE;
	if (top.link !== undefined) {
		const link = links.find((l) => l.index === top.link);
		const mine = signals.filter((s) => s.link === top.link);
		const credential = mine.some((s) => s.code === "link_credential_page" && s.severity === "critical");
		if (link && (link.shown || credential)) return m.EMAIL_HEADLINE_LINK(link.shown ?? null, link.finalHost ? registrableDomain(link.finalHost) : link.domain, credential, link.ageDays ?? null);
	}
	return top.text;
}

/** Attachments whose SHA-256 threat intel knows. Only the hash is looked up. */
async function attachmentReputation(email: EmailInput, deps: AnalyzeDeps): Promise<Signal[]> {
	const S = getMessage().EMAIL_SIGNAL;
	const withHash = email.attachments.filter((a) => typeof a.sha256 === "string" && /^[a-f0-9]{64}$/i.test(a.sha256));
	if (!withHash.length) return [];
	try {
		const hits = await deps.reputation(withHash.map((a) => a.sha256!.toLowerCase()));
		return withHash.flatMap((a) => {
			const hit = hits.get(a.sha256!.toLowerCase());
			return hit ? [signal("attachment_reputation", "critical", S.attachment_reputation(a.name.slice(0, 120), hit.source), "dont_open")] : [];
		});
	} catch {
		return [];
	}
}

function linkContext(ctx: AnalyzeContext): LinkContext {
	return { orgDomains: ctx.orgDomains, protectedDomains: ctx.protectedDomains, approvedOauthAppIds: ctx.approvedOauthAppIds };
}

export async function analyzeEmail(email: EmailInput, ctx: AnalyzeContext, deps: AnalyzeDeps, now = new Date()): Promise<EmailAnalysis> {
	const parsed = analyzeLinks(email.links, linkContext(ctx));
	const enriched: Enriched[] = [];
	for (const link of parsed) enriched.push(await enrichLink(link, linkContext(ctx), deps, enriched.length < MAX_LOOKUP_LINKS));
	const links = enriched.map((e) => e.result);
	const fromDomain = registrableDomain(email.from.address.split("@").pop() || "");
	const external = links.some((l) => !!l.host && !knownHost(l.host, ctx) && !ctx.orgDomains.some((d) => hostIsUnder(l.host, registrableDomain(d))));
	const signals = dedupe([
		...enriched.flatMap((e) => e.signals),
		...(await attachmentReputation(email, deps)),
		...attachmentSignals(email.attachments),
		...senderSignals(email, { orgDomains: ctx.orgDomains, protectedDomains: ctx.protectedDomains, firstTimeSender: ctx.firstTimeSender }),
		...contentSignals(email, { hasLinks: links.length > 0, hasExternalLinks: external, fromFreemail: FREEMAIL_DOMAINS.has(fromDomain) }),
	]);
	const base = deterministicVerdict(signals);
	const ai: AiAssist = deps.assist ? await deps.assist(email, signals, links).catch(() => ({ status: "unavailable", reason: "error" }) as AiAssist) : { status: "off" };
	const combined = combineWithAssist(base, ai);
	return {
		verdict: combined.verdict,
		score: base.score,
		headline: headlineFor(signals, links, combined.verdict),
		signals: signals.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.points - a.points),
		links,
		ai,
		aiRaised: combined.raised,
		analyzedAt: now.toISOString(),
	};
}

/** The "Check a link" box: one pasted address, the same checks as a link in an email. */
export async function checkLink(input: LinkInput, ctx: AnalyzeContext, deps: AnalyzeDeps, now = new Date()): Promise<LinkCheck | null> {
	const [parsed] = analyzeLinks([{ ...input, source: "body" }], linkContext(ctx));
	if (!parsed) return null;
	const e = await enrichLink(parsed, linkContext(ctx), deps, true);
	return { link: e.result, signals: e.signals.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]), analyzedAt: now.toISOString() };
}

function dedupe(signals: Signal[]): Signal[] {
	const seen = new Set<string>();
	return signals.filter((s) => {
		const key = `${s.code}|${s.text}|${s.link ?? ""}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}
