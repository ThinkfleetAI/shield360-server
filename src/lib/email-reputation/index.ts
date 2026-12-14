import { Resolver } from "dns/promises";
import { isIP } from "net";
import { DISPOSABLE_EMAIL_DOMAINS } from "./disposable-email-domains/domains";

// SHIELD: email reputation — what an email address says about the person
// behind it, from the address alone: whether it is an address at all, whether
// its domain is a throwaway inbox service (the vendored CC0 list, shared
// byte for byte with Base316's sign-up policy), whether the domain can receive
// mail (MX, else A/AAAA; a null MX takes none), and whether it is a mainstream
// free provider. Used by organization creation and by Bot Check's siteverify.
//
// Nothing here stores or logs an address. DNS answers are cached per process
// by domain. A DNS failure is reported as `dnsUnavailable`, never as no mail.

export type EmailReputation = {
	/** The lowercased domain, or null when the address is not one. */
	domain: string | null;
	/** Not an address, or an IP literal. */
	invalid: boolean;
	/** On the disposable list, or a subdomain of a listed domain. */
	disposable: boolean;
	/** The domain has no MX, A or AAAA record, or a null MX. False when DNS could not answer. */
	noMx: boolean;
	/** A mainstream free provider (gmail.com, outlook.com, …). Real people use these; not a reason to refuse. */
	freeProvider: boolean;
	/** DNS could not answer in time; `noMx` is then false, not known. */
	dnsUnavailable: boolean;
};

/** Providers real people sign up with: never treated as disposable, never looked up. */
export const FREE_EMAIL_PROVIDERS: ReadonlySet<string> = new Set([
	"gmail.com", "googlemail.com",
	"outlook.com", "hotmail.com", "live.com", "msn.com", "hotmail.co.uk", "hotmail.fr", "hotmail.de", "hotmail.it", "hotmail.es", "outlook.fr", "outlook.de", "live.co.uk", "live.fr",
	"yahoo.com", "ymail.com", "rocketmail.com", "yahoo.co.uk", "yahoo.fr", "yahoo.de", "yahoo.co.jp", "yahoo.ca", "yahoo.com.au", "yahoo.in", "aol.com",
	"icloud.com", "me.com", "mac.com",
	"proton.me", "protonmail.com", "protonmail.ch", "pm.me",
	"gmx.com", "gmx.de", "gmx.net", "web.de", "mail.com", "zoho.com", "yandex.com", "yandex.ru", "fastmail.com", "hey.com", "qq.com", "163.com", "naver.com",
]);

const DISPOSABLE = new Set(DISPOSABLE_EMAIL_DOMAINS);

function domainAndParents(domain: string): string[] {
	const labels = domain.split(".");
	const out: string[] = [];
	for (let i = 0; i <= labels.length - 2; i++) out.push(labels.slice(i).join("."));
	return out;
}

/** Whether a domain, or any parent of it, is on the disposable list. Free providers never are. */
export function isDisposableDomain(domain: string): boolean {
	const value = domain.trim().toLowerCase().replace(/\.$/, "");
	if (FREE_EMAIL_PROVIDERS.has(value)) return false;
	return domainAndParents(value).some((candidate) => DISPOSABLE.has(candidate));
}

export const isFreeEmailProvider = (domain: string) => FREE_EMAIL_PROVIDERS.has(domain.trim().toLowerCase());

/** The lowercased address and domain, or null when it is not an address (or is an IP literal). */
export function parseEmailAddress(email: string): { address: string; domain: string } | null {
	const address = email.trim().toLowerCase();
	const at = address.lastIndexOf("@");
	if (address.length > 254 || at <= 0 || at === address.length - 1) return null;
	const local = address.slice(0, at);
	const rawDomain = address.slice(at + 1);
	if (rawDomain.startsWith("[") || isIP(rawDomain) !== 0) return null;
	const domain = rawDomain.replace(/\.$/, "");
	if (local.length > 64 || local.includes("@") || /\s/.test(local) || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return null;
	const labels = domain.split(".");
	if (
		domain.length > 253 ||
		labels.length < 2 ||
		labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
		/^\d+$/.test(labels[labels.length - 1] ?? "")
	) {
		return null;
	}
	return { address, domain };
}

// --- Mail records -----------------------------------------------------------

export type MailRecords = "found" | "none" | "unavailable";
export type MailRecordLookup = (domain: string) => Promise<MailRecords>;

const DNS_TIMEOUT_MS = 2_000;
const FOUND_TTL_MS = 60 * 60 * 1000;
const NONE_TTL_MS = 10 * 60 * 1000;
const CACHE_LIMIT = 10_000;
const NO_RECORD = new Set(["ENODATA", "ENOTFOUND", "NXDOMAIN"]);
// RFC 2606 testing names answer nothing on the internet: deliverable only outside production, so tests need no network.
const TESTING_TLDS = new Set(["test", "example"]);
const NEVER_MAIL_TLDS = new Set(["invalid", "localhost", "local"]);
const cache = new Map<string, { result: MailRecords; expiresAt: number }>();

const errorCode = (error: unknown) => (error as { code?: string } | null)?.code ?? "";

async function lookupMailRecords(domain: string): Promise<MailRecords> {
	const tld = domain.slice(domain.lastIndexOf(".") + 1);
	if (NEVER_MAIL_TLDS.has(tld)) return "none";
	if (TESTING_TLDS.has(tld)) return process.env.NODE_ENV === "production" ? "none" : "found";

	const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });
	let timer: ReturnType<typeof setTimeout> | undefined;
	const work = (async (): Promise<MailRecords> => {
		try {
			const mx = await resolver.resolveMx(domain);
			if (mx.length === 1 && (mx[0]?.exchange === "" || mx[0]?.exchange === ".")) return "none";
			if (mx.length > 0) return "found";
		} catch (error) {
			if (!NO_RECORD.has(errorCode(error))) return "unavailable";
		}
		const answers = await Promise.allSettled([resolver.resolve4(domain), resolver.resolve6(domain)]);
		if (answers.some((answer) => answer.status === "fulfilled" && answer.value.length > 0)) return "found";
		return answers.some((answer) => answer.status === "rejected" && !NO_RECORD.has(errorCode(answer.reason))) ? "unavailable" : "none";
	})();
	const timeout = new Promise<MailRecords>((resolve) => {
		timer = setTimeout(() => {
			resolver.cancel();
			resolve("unavailable");
		}, DNS_TIMEOUT_MS + 500);
	});
	try {
		return await Promise.race([work, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/** The DNS lookup, cached by domain. A failed lookup is not cached. */
export const cachedMailRecords: MailRecordLookup = async (domain) => {
	const now = Date.now();
	const hit = cache.get(domain);
	if (hit && hit.expiresAt > now) return hit.result;
	const result = await lookupMailRecords(domain);
	if (result !== "unavailable") {
		if (cache.size >= CACHE_LIMIT) {
			const oldest = cache.keys().next().value;
			if (oldest !== undefined) cache.delete(oldest);
		}
		cache.delete(domain);
		cache.set(domain, { result, expiresAt: now + (result === "found" ? FOUND_TTL_MS : NONE_TTL_MS) });
	}
	return result;
};

let lookupOverride: MailRecordLookup | null = null;

/** Tests only: answer mail-record lookups without the network. `null` restores DNS. */
export function setMailRecordLookupForTests(lookup: MailRecordLookup | null) {
	lookupOverride = lookup;
}

// --- The assessment ---------------------------------------------------------

/**
 * Everything the address says. `checkMx: false` skips DNS (only the list and
 * the shape are read); a disposable or free-provider domain is never looked up.
 */
export async function emailReputation(email: string, options: { checkMx?: boolean; lookup?: MailRecordLookup } = {}): Promise<EmailReputation> {
	const parsed = parseEmailAddress(email);
	if (!parsed) return { domain: null, invalid: true, disposable: false, noMx: false, freeProvider: false, dnsUnavailable: false };
	const { domain } = parsed;
	const freeProvider = isFreeEmailProvider(domain);
	const disposable = !freeProvider && isDisposableDomain(domain);
	const base = { domain, invalid: false, disposable, noMx: false, freeProvider, dnsUnavailable: false };
	if (freeProvider || disposable || options.checkMx === false) return base;
	const records = await (options.lookup ?? lookupOverride ?? cachedMailRecords)(domain);
	return { ...base, noMx: records === "none", dnsUnavailable: records === "unavailable" };
}
