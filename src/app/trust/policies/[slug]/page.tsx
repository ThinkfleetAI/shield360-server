import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import ReactMarkdown from "react-markdown";
import { ArrowLeft } from "lucide-react";
import getMessage from "@/constants/messages";
import { findPolicy } from "@/lib/trust/catalog";
import { publicPolicyText } from "@/lib/trust/public";

// SHIELD: trust center — one public policy. Served only when the policy is
// approved, readable by anyone and its text is no longer a draft
// (lib/trust/catalog.ts policyVisibility); anything else is a 404.

export const dynamic = "force-dynamic";

// SHIELD: Next.js 15 — params arrive as a promise.
type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata(props: Props): Promise<Metadata> {
	const params = await props.params;
	const m = getMessage();
	const policy = findPolicy(params.slug);
	return { title: policy ? `${m.TRUST_POLICY_TITLES[policy.slug] ?? policy.slug} | ${m.TRUST_PAGE_TITLE}` : m.TRUST_PAGE_TITLE };
}

const PROSE =
	"text-sm leading-6 text-text-secondary [&_a]:text-brand-secondary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-border-secondary [&_blockquote]:pl-3 [&_code]:font-mono [&_code]:text-xs [&_h1]:mb-4 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:text-text-primary [&_h2]:mb-2 [&_h2]:mt-8 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-text-primary [&_h3]:mt-6 [&_h3]:font-semibold [&_li]:mt-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mt-3 [&_strong]:text-text-primary [&_ul]:list-disc [&_ul]:pl-5";

export default async function TrustPolicyPage(props: Props) {
	const params = await props.params;
	const m = getMessage();
	if (!findPolicy(params.slug)) notFound();
	const text = await publicPolicyText(params.slug);
	if (!text) notFound();
	return (
		<div className="min-h-screen bg-bg-secondary">
			<main className="mx-auto max-w-3xl px-4 py-8 sm:py-12">
				<Link href="/trust#resources" className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-secondary hover:underline">
					<ArrowLeft className="h-4 w-4" aria-hidden />
					{m.TRUST_POLICY_BACK}
				</Link>
				<article className={`mt-6 rounded-xl border border-border-secondary bg-bg-primary p-5 sm:p-8 ${PROSE}`}>
					<ReactMarkdown skipHtml>{text}</ReactMarkdown>
				</article>
			</main>
		</div>
	);
}
