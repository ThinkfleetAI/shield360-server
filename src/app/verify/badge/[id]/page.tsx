import type { Metadata } from "next";
import { headers } from "next/headers";
import { CheckCircle2, ShieldQuestion } from "lucide-react";
import getMessage from "@/constants/messages";
import { publicRateLimit } from "@/lib/security/badges/http";
import { UNAVAILABLE, publicBadge, type PublicBadge } from "@/lib/security/badges/public";
import { consoleLog } from "@/utils/log";

// SHIELD: "Secured by Shield360" badge — the public verification page a badge
// links to. No sign-in: it is for the site's visitors. It reads the badge's
// stored evaluation (never ClickHouse), and says only what the badge's public
// statement says: the app's display name, the organisation when the owner
// opted in, the checks that passed, when they were last verified and the
// sites the badge is registered for, so a visitor can tell whether it is on
// the right site. A badge that does not verify shows one neutral message.

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: getMessage().APP_BADGE_PAGE_TITLE, robots: { index: false, follow: false } };

function Unavailable({ limited }: { limited?: boolean }) {
	const m = getMessage();
	return (
		<div className="text-center">
			<ShieldQuestion className="mx-auto h-10 w-10 text-stone-400 dark:text-stone-500" />
			<h1 className="mt-3 text-lg font-semibold text-stone-900 dark:text-stone-100">{m.APP_BADGE_PAGE_UNAVAILABLE_TITLE}</h1>
			<p className="mx-auto mt-2 max-w-md text-sm text-stone-600 dark:text-stone-400">{limited ? m.APP_BADGE_RATE_LIMITED : m.APP_BADGE_PAGE_UNAVAILABLE_BODY}</p>
		</div>
	);
}

function Verified({ badge }: { badge: Extract<PublicBadge, { status: "verified" }> }) {
	const m = getMessage();
	const verifiedAt = new Date(badge.verifiedAt);
	return (
		<div>
			<div className="flex items-start gap-3">
				<CheckCircle2 className="mt-0.5 h-8 w-8 shrink-0 text-emerald-600 dark:text-emerald-400" />
				<div>
					<h1 className="text-lg font-semibold text-stone-900 dark:text-stone-100">{m.APP_BADGE_PAGE_VERIFIED_TITLE(badge.app)}</h1>
					{badge.organisation ? <p className="mt-0.5 text-sm text-stone-600 dark:text-stone-400">{m.APP_BADGE_PAGE_OPERATED_BY(badge.organisation)}</p> : null}
					<p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
						{m.APP_BADGE_PAGE_LAST_VERIFIED} <time dateTime={badge.verifiedAt}>{verifiedAt.toUTCString()}</time>
					</p>
				</div>
			</div>

			<h2 className="mt-6 text-sm font-semibold text-stone-900 dark:text-stone-100">{m.APP_BADGE_PAGE_CHECKS}</h2>
			<ul className="mt-2 space-y-2">
				{badge.checks.map((check) => (
					<li key={check} className="flex items-start gap-2 text-sm">
						<CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
						<span>
							<span className="font-medium text-stone-900 dark:text-stone-100">{m.APP_BADGE_CHECK_LABELS[check]}</span>
							<span className="block text-stone-600 dark:text-stone-400">{m.APP_BADGE_CHECK_PUBLIC_DESCRIPTIONS[check]}</span>
						</span>
					</li>
				))}
			</ul>

			<h2 className="mt-6 text-sm font-semibold text-stone-900 dark:text-stone-100">{m.APP_BADGE_PAGE_SITES}</h2>
			{badge.domains.length ? (
				<>
					<ul className="mt-2 flex flex-wrap gap-2">
						{badge.domains.map((domain) => (
							<li key={domain} className="rounded-sm border border-stone-200 px-2 py-0.5 font-mono text-xs text-stone-800 dark:border-stone-700 dark:text-stone-200">
								{domain}
							</li>
						))}
					</ul>
					<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.APP_BADGE_PAGE_SITES_HINT}</p>
				</>
			) : (
				<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.APP_BADGE_PAGE_NO_SITES}</p>
			)}

			<p className="mt-6 border-t border-stone-200 pt-4 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">{m.APP_BADGE_PAGE_LIMITS}</p>
			<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
				{m.APP_BADGE_PAGE_OFFLINE}{" "}
				<a className="text-sky-700 hover:underline dark:text-sky-400" href={`/api/badges/${badge.publicId}`}>
					{m.APP_BADGE_PAGE_STATEMENT_LINK}
				</a>
			</p>
		</div>
	);
}

export default async function VerifyBadgePage(props: { params: Promise<{ id: string }> }) {
	// SHIELD: Next.js 15 — params arrive as a promise.
	const params = await props.params;
	const m = getMessage();
	const limited = await publicRateLimit({ headers: await headers() }, "page");
	let badge: PublicBadge = UNAVAILABLE;
	if (!limited) {
		try {
			badge = await publicBadge(String(params?.id || ""));
		} catch (err) {
			consoleLog(`Badge page lookup failed: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	return (
		<main className="flex min-h-screen items-center justify-center bg-stone-50 px-4 py-12 dark:bg-stone-950">
			<div className="w-full max-w-lg rounded-lg border border-stone-200 bg-white p-6 shadow-xs dark:border-stone-800 dark:bg-stone-900">
				<p className="mb-4 text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.APP_BADGE_PAGE_KICKER}</p>
				{badge.status === "verified" ? <Verified badge={badge} /> : <Unavailable limited={!!limited} />}
			</div>
		</main>
	);
}
