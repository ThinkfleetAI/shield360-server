import type { Metadata } from "next";
import { notFound } from "next/navigation";
import TrustPage from "@/components/trust/trust-page";
import getMessage from "@/constants/messages";
import { readTrustCenter } from "@/lib/trust/public";

// SHIELD: trust center — Shield360's own public trust page. No sign-in: like
// /verify and /assess it is outside the middleware matcher, and on the trust
// host (SHIELD360_TRUST_HOST) it is the root. Cloud edition only; nothing on
// it comes from a customer organization (lib/trust/public.ts).

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
	title: getMessage().TRUST_PAGE_TITLE,
	description: getMessage().TRUST_PAGE_DESCRIPTION,
};

export default async function TrustCenterPage() {
	const data = await readTrustCenter();
	if (!data) notFound();
	return <TrustPage data={data} />;
}
