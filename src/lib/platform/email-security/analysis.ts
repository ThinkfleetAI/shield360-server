import { createHash } from "crypto";
import type {
	AuthResult,
	EmailSignal,
	EmailThreatSeverity,
	EmailThreatType,
} from "./types";

type MessageHeaders = {
	from: string;
	replyTo: string;
	returnPath: string;
	receivedSpf: string;
	dkimSignature: string;
	authenticationResults: string;
};

export type AnalyzedMessage = {
	messageId: string;
	internetMessageId: string;
	senderAddress: string;
	senderDisplayName: string;
	recipientAddress: string;
	subjectHash: string;
	senderDomain: string;
	spfResult: AuthResult;
	dkimResult: AuthResult;
	dmarcResult: AuthResult;
	replyToMismatch: boolean;
	linkCount: number;
	suspiciousLinkCount: number;
	hasAttachment: boolean;
	signals: EmailSignal[];
	threatType: EmailThreatType | null;
	severity: EmailThreatSeverity | null;
	confidence: number;
};

export type GraphMessage = {
	id: string;
	internetMessageId?: string;
	sender?: { emailAddress?: { address?: string; name?: string } };
	from?: { emailAddress?: { address?: string; name?: string } };
	replyTo?: Array<{ emailAddress?: { address?: string } }>;
	toRecipients?: Array<{ emailAddress?: { address?: string } }>;
	subject?: string;
	body?: { contentType?: string; content?: string };
	internetMessageHeaders?: Array<{ name: string; value: string }>;
	hasAttachments?: boolean;
	receivedDateTime?: string;
};

const SUSPICIOUS_TLDS = new Set([
	"tk", "ml", "ga", "cf", "gq", "buzz", "top", "xyz", "icu", "click",
	"work", "rest", "cam", "surf", "monster", "cyou",
]);

const URGENCY_PATTERNS = [
	/\b(urgent|immediately|right away|asap|act now|time.?sensitive)\b/i,
	/\b(verify your|confirm your|update your|validate your)\s+(account|identity|password|credentials)\b/i,
	/\b(suspended|locked|compromised|unauthorized)\s+(account|access|activity)\b/i,
	/\b(within\s+\d+\s+(hour|minute|day)s?)\b/i,
];

const PAYMENT_PATTERNS = [
	/\b(wire transfer|bank transfer|payment|invoice|purchase order)\b/i,
	/\b(gift card|prepaid card|bitcoin|crypto|cryptocurrency)\b/i,
	/\b(routing number|account number|IBAN|SWIFT)\b/i,
];

const CREDENTIAL_PATTERNS = [
	/\b(click here to verify|click to confirm|sign in to|log in to)\b/i,
	/\b(reset your password|change your password|update credentials)\b/i,
	/\b(enter your .{0,20}(password|credentials|login|pin))\b/i,
];

export function hashSubject(subject: string): string {
	return createHash("sha256").update(subject || "").digest("hex");
}

function extractDomain(email: string): string {
	return (email.split("@")[1] || "").toLowerCase();
}

function parseAuthResult(header: string, mechanism: string): AuthResult {
	const pattern = new RegExp(`${mechanism}=([a-z]+)`, "i");
	const match = header.match(pattern);
	return (match?.[1]?.toLowerCase() as AuthResult) || "none";
}

function extractLinks(html: string): string[] {
	const urls: string[] = [];
	const hrefPattern = /href=["']?(https?:\/\/[^"'\s>]+)/gi;
	let m: RegExpExecArray | null;
	while ((m = hrefPattern.exec(html)) !== null) urls.push(m[1]);
	return urls;
}

function isSuspiciousUrl(url: string): boolean {
	try {
		const u = new URL(url);
		const host = u.hostname.toLowerCase();
		if (host.match(/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/)) return true;
		const tld = host.split(".").pop() || "";
		if (SUSPICIOUS_TLDS.has(tld)) return true;
		if (host.length > 50) return true;
		if (u.pathname.includes("@") || u.search.includes("redirect")) return true;
		return false;
	} catch {
		return true;
	}
}

function isCousinDomain(senderDomain: string, orgDomains: Set<string>): boolean {
	for (const org of Array.from(orgDomains)) {
		const base = org.split(".")[0];
		if (senderDomain === org) continue;
		if (senderDomain.includes(base) && senderDomain !== org) return true;
		const sDist = levenshtein(senderDomain.split(".")[0], base);
		if (sDist > 0 && sDist <= 2) return true;
	}
	return false;
}

function levenshtein(a: string, b: string): number {
	const m = a.length;
	const n = b.length;
	const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
	for (let i = 0; i <= m; i++) dp[i][0] = i;
	for (let j = 0; j <= n; j++) dp[0][j] = j;
	for (let i = 1; i <= m; i++) {
		for (let j = 1; j <= n; j++) {
			dp[i][j] = a[i - 1] === b[j - 1]
				? dp[i - 1][j - 1]
				: 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
		}
	}
	return dp[m][n];
}

function getHeaders(msg: GraphMessage): MessageHeaders {
	const hdrs = msg.internetMessageHeaders || [];
	const get = (name: string) => hdrs.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || "";
	return {
		from: get("From"),
		replyTo: get("Reply-To"),
		returnPath: get("Return-Path"),
		receivedSpf: get("Received-SPF"),
		dkimSignature: get("DKIM-Signature"),
		authenticationResults: get("Authentication-Results"),
	};
}

export function analyzeMessage(
	msg: GraphMessage,
	orgDomains: Set<string>,
	executiveUpns: Set<string>,
): AnalyzedMessage {
	const signals: EmailSignal[] = [];
	const senderAddr = (msg.from?.emailAddress?.address || msg.sender?.emailAddress?.address || "").toLowerCase();
	const senderName = msg.from?.emailAddress?.name || msg.sender?.emailAddress?.name || "";
	const recipientAddr = (msg.toRecipients?.[0]?.emailAddress?.address || "").toLowerCase();
	const senderDomain = extractDomain(senderAddr);
	const replyToAddr = (msg.replyTo?.[0]?.emailAddress?.address || "").toLowerCase();
	const headers = getHeaders(msg);
	const body = msg.body?.content || "";
	const bodyLower = body.toLowerCase();

	const authResults = headers.authenticationResults;
	const spf = parseAuthResult(authResults || headers.receivedSpf, "spf");
	const dkim = parseAuthResult(authResults, "dkim");
	const dmarc = parseAuthResult(authResults, "dmarc");

	// SPF/DKIM/DMARC failures
	if (spf === "fail" || spf === "softfail") signals.push({ name: "spf_fail", weight: 0.25, detail: `SPF ${spf}` });
	if (dkim === "fail") signals.push({ name: "dkim_fail", weight: 0.3, detail: "DKIM failed" });
	if (dmarc === "fail") signals.push({ name: "dmarc_fail", weight: 0.35, detail: "DMARC failed" });

	// Reply-to mismatch
	const replyToMismatch = !!(replyToAddr && replyToAddr !== senderAddr && extractDomain(replyToAddr) !== senderDomain);
	if (replyToMismatch) signals.push({ name: "reply_to_mismatch", weight: 0.3, detail: `Reply-To ${replyToAddr} differs from sender ${senderAddr}` });

	// Cousin domain / typosquat
	if (senderDomain && isCousinDomain(senderDomain, orgDomains)) {
		signals.push({ name: "cousin_domain", weight: 0.4, detail: `Sender domain ${senderDomain} resembles an org domain` });
	}

	// Suspicious TLD
	const tld = senderDomain.split(".").pop() || "";
	if (SUSPICIOUS_TLDS.has(tld)) {
		signals.push({ name: "suspicious_tld", weight: 0.15, detail: `TLD .${tld} is frequently abused` });
	}

	// Link analysis
	const links = extractLinks(body);
	const suspiciousLinks = links.filter(isSuspiciousUrl);
	if (suspiciousLinks.length > 0) {
		signals.push({ name: "suspicious_links", weight: 0.3, detail: `${suspiciousLinks.length} of ${links.length} links look suspicious` });
	}

	// Urgency language
	const urgencyHits = URGENCY_PATTERNS.filter((p) => p.test(bodyLower));
	if (urgencyHits.length > 0) {
		signals.push({ name: "urgency_language", weight: 0.2, detail: `${urgencyHits.length} urgency pattern(s) in body` });
	}

	// Payment / wire transfer language
	const paymentHits = PAYMENT_PATTERNS.filter((p) => p.test(bodyLower));
	if (paymentHits.length > 0) {
		signals.push({ name: "payment_language", weight: 0.25, detail: `${paymentHits.length} payment-related pattern(s)` });
	}

	// Credential harvesting language
	const credHits = CREDENTIAL_PATTERNS.filter((p) => p.test(bodyLower));
	if (credHits.length > 0) {
		signals.push({ name: "credential_language", weight: 0.3, detail: `${credHits.length} credential-harvesting pattern(s)` });
	}

	// Executive impersonation (BEC)
	const senderNameLower = senderName.toLowerCase();
	let executiveImpersonation = false;
	for (const exec of Array.from(executiveUpns)) {
		const execName = exec.split("@")[0].replace(/\./g, " ").toLowerCase();
		if (senderNameLower.includes(execName) && !orgDomains.has(senderDomain)) {
			executiveImpersonation = true;
			signals.push({ name: "executive_impersonation", weight: 0.5, detail: `Display name "${senderName}" matches executive ${exec} but sent from external domain` });
			break;
		}
	}

	// Score and classify
	const totalWeight = signals.reduce((sum, s) => sum + s.weight, 0);
	const confidence = Math.min(totalWeight, 1);

	let threatType: EmailThreatType | null = null;
	let severity: EmailThreatSeverity | null = null;

	if (executiveImpersonation && paymentHits.length > 0) {
		threatType = "bec";
		severity = confidence >= 0.8 ? "critical" : "high";
	} else if (executiveImpersonation) {
		threatType = "impersonation";
		severity = confidence >= 0.7 ? "high" : "medium";
	} else if (credHits.length > 0 && suspiciousLinks.length > 0) {
		threatType = "credential_harvest";
		severity = confidence >= 0.7 ? "high" : "medium";
	} else if (signals.some((s) => s.name === "cousin_domain") || (spf === "fail" && dmarc === "fail")) {
		threatType = "spoofing";
		severity = confidence >= 0.6 ? "high" : "medium";
	} else if (urgencyHits.length > 0 && (suspiciousLinks.length > 0 || replyToMismatch)) {
		threatType = "phishing";
		severity = confidence >= 0.7 ? "high" : "medium";
	} else if (paymentHits.length > 0 && urgencyHits.length > 0) {
		threatType = "social_engineering";
		severity = confidence >= 0.6 ? "medium" : "low";
	}

	if (!threatType && confidence >= 0.4) {
		threatType = "phishing";
		severity = confidence >= 0.6 ? "medium" : "low";
	}

	return {
		messageId: msg.id,
		internetMessageId: msg.internetMessageId || "",
		senderAddress: senderAddr,
		senderDisplayName: senderName,
		recipientAddress: recipientAddr,
		subjectHash: hashSubject(msg.subject || ""),
		senderDomain,
		spfResult: spf,
		dkimResult: dkim,
		dmarcResult: dmarc,
		replyToMismatch,
		linkCount: links.length,
		suspiciousLinkCount: suspiciousLinks.length,
		hasAttachment: !!msg.hasAttachments,
		signals,
		threatType,
		severity,
		confidence,
	};
}
