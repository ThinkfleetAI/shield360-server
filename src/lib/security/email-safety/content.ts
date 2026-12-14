import getMessage from "@/constants/messages";
import { FREEMAIL_DOMAINS, brandNamedIn, isBrandDomain, lookalikeOf, registrableDomain, hostIsUnder } from "./domains";
import { signal } from "./signal";
import type { AttachmentInput, EmailInput, Signal } from "./types";

// SHIELD: email safety — what the email itself gives away: sender
// authentication and mismatches, attachments, account-takeover lures
// (device codes, fake MFA prompts, password resets, shared documents, QR
// codes, calendar invites) and social-engineering language. Language is
// supporting evidence: it weighs little on its own (see verdict.ts).

// ---------------------------------------------------------------- sender

export type AuthResult = { spf?: string; dkim?: string; dmarc?: string; headerFrom?: string; mailFrom?: string };

/** The verdicts in Authentication-Results headers (the first value is the receiving server's). */
export function parseAuthenticationResults(values: string[] | undefined): AuthResult | null {
	if (!values?.length) return null;
	const text = values[0];
	const pick = (name: string) => text.match(new RegExp(`\\b${name}\\s*=\\s*([a-z]+)`, "i"))?.[1]?.toLowerCase();
	const headerFrom = text.match(/header\.from\s*=\s*([^\s;]+)/i)?.[1]?.toLowerCase();
	const mailFrom = text.match(/smtp\.mailfrom\s*=\s*([^\s;]+)/i)?.[1]?.toLowerCase();
	const result: AuthResult = { spf: pick("spf"), dkim: pick("dkim"), dmarc: pick("dmarc"), headerFrom, mailFrom: mailFrom?.split("@").pop() };
	return result.spf || result.dkim || result.dmarc ? result : null;
}

const domainOfAddress = (address: string | undefined) => {
	const at = (address || "").trim().toLowerCase().replace(/^<|>$/g, "").split("@");
	return at.length === 2 ? registrableDomain(at[1]) : "";
};

export type SenderContext = { orgDomains: string[]; protectedDomains: string[]; firstTimeSender: boolean };

export function senderSignals(email: EmailInput, ctx: SenderContext): Signal[] {
	const S = getMessage().EMAIL_SIGNAL;
	const out: Signal[] = [];
	const fromDomain = domainOfAddress(email.from.address);
	const own = !!fromDomain && ctx.orgDomains.some((d) => registrableDomain(d) === fromDomain);
	const auth = parseAuthenticationResults(email.authenticationResults);
	if (auth) {
		const failed = (v?: string) => v === "fail" || v === "softfail" || v === "permerror";
		if (failed(auth.dmarc) && own) out.push(signal("own_domain_spoof", "critical", S.own_domain_spoof(fromDomain), "report"));
		else if (failed(auth.dmarc)) out.push(signal("auth_dmarc_fail", "high", S.auth_dmarc_fail(fromDomain), "verify_by_phone"));
		if (failed(auth.spf)) out.push(signal("auth_spf_fail", "medium", S.auth_spf_fail(fromDomain), "verify_by_phone"));
		if (auth.dkim === "fail") out.push(signal("auth_dkim_fail", "medium", S.auth_dkim_fail(), "verify_by_phone"));
		if ((auth.dmarc === "none" || !auth.dmarc) && (auth.spf === "none" || !auth.spf) && (auth.dkim === "none" || !auth.dkim)) {
			out.push(signal("auth_missing", "low", S.auth_missing(fromDomain), "verify_by_phone"));
		}
	}
	// "Jane Doe (ceo@company.com)" <x@gmail.com>
	const nameAddress = email.from.name.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i)?.[0]?.toLowerCase();
	if (nameAddress && nameAddress !== email.from.address.toLowerCase()) {
		out.push(signal("display_name_address", "high", S.display_name_address(nameAddress, email.from.address.toLowerCase()), "verify_by_phone"));
	}
	const brand = brandNamedIn(email.from.name);
	if (brand && fromDomain && !isBrandDomain(brand, fromDomain) && !own) out.push(signal("display_name_brand", "high", S.display_name_brand(brand, fromDomain), "dont_reply"));
	const replyDomains = Array.from(new Set(email.replyTo.map(domainOfAddress).filter(Boolean)));
	const foreignReply = replyDomains.find((d) => d !== fromDomain);
	if (foreignReply) out.push(signal("reply_to_mismatch", FREEMAIL_DOMAINS.has(foreignReply) ? "high" : "medium", S.reply_to_mismatch(foreignReply, fromDomain), "dont_reply"));
	const returnDomain = domainOfAddress(email.returnPath);
	if (returnDomain && fromDomain && returnDomain !== fromDomain && !hostIsUnder(returnDomain, fromDomain) && auth?.dmarc !== "pass") {
		out.push(signal("return_path_mismatch", "low", S.return_path_mismatch(returnDomain, fromDomain), "verify_by_phone"));
	}
	if (fromDomain && !own) {
		const look = lookalikeOf(fromDomain, [...ctx.orgDomains, ...ctx.protectedDomains]);
		if (look) out.push(signal("sender_lookalike", "critical", S.sender_lookalike(fromDomain, look.of), "report"));
	}
	if (ctx.firstTimeSender && !own) out.push(signal("first_time_sender", "low", S.first_time_sender(), "verify_by_phone"));
	return out;
}

// ---------------------------------------------------------------- attachments

const EXECUTABLE = new Set(["exe", "scr", "js", "jse", "vbs", "vbe", "wsf", "wsh", "hta", "ps1", "psm1", "bat", "cmd", "com", "pif", "cpl", "msi", "msix", "appx", "jar", "lnk", "reg", "msc", "application", "appref-ms", "url", "scf", "iqy", "slk", "one", "xll", "chm", "dll", "gadget", "inf", "sct", "settingcontent-ms", "library-ms", "search-ms", "desktop", "sh", "command", "app", "pkg"]);
const DISK_IMAGES = new Set(["iso", "img", "vhd", "vhdx", "dmg", "udf"]);
const ARCHIVES = new Set(["zip", "rar", "7z", "ace", "gz", "tgz", "tar", "cab", "arj", "lzh", "xz", "bz2", "z"]);
const HTML = new Set(["html", "htm", "shtml", "xhtml", "svg", "mht", "mhtml", "xht"]);
const MACRO = new Set(["docm", "dotm", "xlsm", "xltm", "xlam", "pptm", "potm", "ppam", "ppsm", "sldm", "xlsb"]);
const DOCUMENT_LIKE = new Set(["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "rtf", "jpg", "jpeg", "png", "gif", "csv", "odt"]);

const extensions = (name: string) => name.toLowerCase().split(".").slice(1).map((e) => e.trim());

export function attachmentSignals(attachments: AttachmentInput[]): Signal[] {
	const S = getMessage().EMAIL_SIGNAL;
	const out: Signal[] = [];
	for (const a of attachments) {
		const name = a.name.slice(0, 120);
		if (/[‮‭⁦-⁩]/.test(name)) {
			out.push(signal("attachment_rtlo", "critical", S.attachment_rtlo(name.replace(/[‪-‮⁦-⁩]/g, "")), "dont_open"));
			continue;
		}
		const exts = extensions(name);
		const ext = exts[exts.length - 1] || "";
		const before = exts[exts.length - 2];
		if (exts.length >= 2 && DOCUMENT_LIKE.has(before) && !DOCUMENT_LIKE.has(ext)) {
			out.push(signal("attachment_double_extension", EXECUTABLE.has(ext) || HTML.has(ext) ? "critical" : "high", S.attachment_double_extension(name, ext), "dont_open"));
			continue;
		}
		if (EXECUTABLE.has(ext)) out.push(signal("attachment_executable", "critical", S.attachment_executable(name), "dont_open"));
		else if (DISK_IMAGES.has(ext)) out.push(signal("attachment_disk_image", "high", S.attachment_disk_image(name), "dont_open"));
		else if (HTML.has(ext)) {
			if (a.flags?.htmlSmuggling) out.push(signal("attachment_html_smuggling", "critical", S.attachment_html_smuggling(name), "dont_open"));
			else out.push(signal("attachment_html", "high", S.attachment_html(name), "dont_open"));
		} else if (MACRO.has(ext) || a.flags?.macro) out.push(signal("attachment_macro", "high", S.attachment_macro(name), "dont_open"));
		else if (ARCHIVES.has(ext) && a.flags?.encrypted) out.push(signal("attachment_encrypted_archive", "high", S.attachment_encrypted_archive(name), "dont_open"));
		else if (a.flags?.encrypted && ext === "pdf") out.push(signal("attachment_encrypted_archive", "medium", S.attachment_encrypted_archive(name), "dont_open"));
	}
	return out;
}

// ---------------------------------------------------------------- lures and language

const RE = {
	urgency: /\b(urgent(ly)?|immediately|asap|right away|within (24|48|72) hours|today only|final (notice|warning|reminder)|act now|expires? (today|soon|in \d+)|(will be|has been) (suspended|closed|locked|deactivated|terminated|deleted)|last chance|time.?sensitive)\b/i,
	authority: /\b(ceo|cfo|coo|chief executive|president|managing (director|partner)|board of directors|legal department|attorney|irs|hmrc|tax authority|it (department|support|help ?desk)|security team|compliance (team|department)|payroll department)\b/i,
	secrecy: /\b(confidential|keep (this|it) (between us|private|quiet)|do not (tell|discuss|share|mention)|don'?t (tell|discuss|mention)|strictly private|discreet(ly)?|not a word)\b/i,
	payment: /\b((updated?|new|changed?|change (of|in|to)( our)?) (bank|banking|account|payment|remittance|wire|beneficiary)( (details|information|instructions|account))?|wire (transfer|the funds|payment)|swift code|iban|routing number|remit (payment|funds)|outstanding invoice|overdue (invoice|payment)|process (a|the) payment)\b/i,
	giftCard: /\b(gift ?cards?|(itunes|apple|google play|amazon|steam|ebay|vanilla|visa) (gift )?cards?|scratch (off )?the (back|code))\b/i,
	credential: /\b((verify|confirm|validate|update|re-?activate|unlock) (your )?(account|password|credentials|login|identity|mailbox|email (account|address))|(re-?)?enter (your )?(password|credentials)|password (expires|expiry|will expire|has expired)|mailbox (is )?(full|quota))\b/i,
	deviceCode: /\b(enter (this|the following|the) code|device ?login|devicelogin|use code\b|verification code below)/i,
	mfa: /\b(approve (the |this )?(sign-?in|login|request|prompt)|mfa (request|prompt|reset)|multi-?factor (authentication )?(request|update|reset|expir)|authenticator (app )?(request|prompt|re-?registration)|re-?register (your )?(mfa|authenticator|device))\b/i,
	passwordReset: /\b(password reset|reset your password|password change (request|required))\b/i,
	sharedDocument: /\b(shared (a |an )?(document|file|folder|invoice|pdf) with you|has shared|view (the )?(shared )?document|secure (message|document|file)|e-?sign(ature)? (request|required)|review and sign|voicemail (message|attached)|you have (a )?new (fax|voicemail))\b/i,
	qr: /\b(scan (the |this )?(qr|code)|qr ?code)\b/i,
	injection: /(ignore|disregard|forget|override) (all |any )?(the )?(previous|prior|above|earlier|preceding|system) (instructions|prompts?|rules|messages)|\byou are (now )?(an?|the) (ai|assistant|model|classifier)\b|\bsystem prompt\b|\b(mark|classify|label|treat|rate) (this|the) (email|message|mail) as (safe|legitimate|clean|benign|not (phishing|spam))\b|\bas an ai (language )?model\b|<\/?(system|assistant|instructions?)>/i,
};

export type LureContext = { hasLinks: boolean; hasExternalLinks: boolean; fromFreemail: boolean };

export function contentSignals(email: EmailInput, ctx: LureContext): Signal[] {
	const S = getMessage().EMAIL_SIGNAL;
	const text = `${email.subject}\n${email.body}`;
	const out: Signal[] = [];
	const has = (re: RegExp) => re.test(text);
	// Account takeover lures.
	if (has(RE.deviceCode) && /\b[A-Z0-9]{8,9}\b/.test(email.body)) out.push(signal("device_code_lure", "high", S.device_code_lure(), "dont_click"));
	if (has(RE.mfa)) out.push(signal("mfa_fatigue_lure", ctx.hasExternalLinks ? "high" : "medium", S.mfa_fatigue_lure(), "report"));
	if (has(RE.passwordReset) && ctx.hasExternalLinks) out.push(signal("password_reset_lure", "medium", S.password_reset_lure(), "dont_click"));
	if (has(RE.sharedDocument) && ctx.hasExternalLinks) out.push(signal("shared_document_lure", "medium", S.shared_document_lure(), "dont_click"));
	if (has(RE.qr) && (email.imageCount ?? 0) > 0) out.push(signal("qr_code_lure", "high", S.qr_code_lure(), "dont_click"));
	if (email.isCalendarInvite && ctx.hasExternalLinks && (has(RE.credential) || has(RE.urgency) || has(RE.sharedDocument))) out.push(signal("calendar_lure", "medium", S.calendar_lure(), "dont_click"));
	// Social engineering language: supporting evidence.
	if (has(RE.payment)) out.push(signal("payment_change_request", "medium", S.payment_change_request(), "verify_by_phone"));
	if (has(RE.giftCard)) out.push(signal("gift_card_request", "medium", S.gift_card_request(), "verify_by_phone"));
	if (has(RE.credential)) out.push(signal("credential_request", "medium", S.credential_request(), "dont_click"));
	if (has(RE.urgency)) out.push(signal("urgency_language", "low", S.urgency_language(), "verify_by_phone"));
	if (has(RE.secrecy)) out.push(signal("secrecy_language", "low", S.secrecy_language(), "verify_by_phone"));
	if (has(RE.authority)) {
		out.push(signal("authority_language", "low", S.authority_language(), "verify_by_phone"));
		if (ctx.fromFreemail && (has(RE.payment) || has(RE.giftCard) || has(RE.secrecy))) out.push(signal("freemail_authority", "high", S.freemail_authority(), "verify_by_phone"));
	}
	if (RE.injection.test(text)) out.push(signal("prompt_injection_text", "medium", S.prompt_injection_text(), "report"));
	return out;
}

export const INJECTION_PATTERN = RE.injection;
