import { notFound, redirect } from "next/navigation";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/app/auth";
import getMessage from "@/constants/messages";
import { usesBase316 } from "@/lib/base316/config";
import { isMarketplaceProvider, signInUrl } from "@/lib/base316/marketplace/landing";
import { SECRET_STORE_COMMANDS } from "@/lib/base316/marketplace/claim";
import MarketplaceClaim from "@/components/base316/marketplace-claim";

export const dynamic = "force-dynamic";

// SHIELD: cloud marketplaces — after the landing route sealed the purchase
// token: the buyer signs in (Azure: Microsoft Entra sign-in, as Azure
// Marketplace certification requires), sees which organization the purchase
// goes to, and claims it. The claim route authorizes (billing.manage) and
// spends the token; this page only shows.

export default async function Page({ params, searchParams }: { params: Promise<{ provider: string }>; searchParams: Promise<{ missing?: string }> }) {
	if (!usesBase316()) notFound();
	const { provider } = await params;
	if (!isMarketplaceProvider(provider)) notFound();
	const m = getMessage();
	const session = await getServerSession(authOptions).catch(() => null);
	if (!session?.user) redirect(signInUrl(provider));
	const { getCurrentOrganisation } = await import("@/lib/organisation");
	const organisation = await getCurrentOrganisation().catch(() => null);
	const { missing } = await searchParams;
	return (
		<main className="flex min-h-screen items-start justify-center bg-white p-4 dark:bg-stone-950 sm:p-10">
			<div className="flex w-full max-w-2xl flex-col gap-4 rounded-md border border-stone-200 p-6 dark:border-stone-800">
				<h1 className="text-xl font-semibold text-stone-900 dark:text-stone-100">{m.MARKETPLACE_TITLE(provider)}</h1>
				{!organisation ? (
					<p role="alert" className="text-sm text-red-600 dark:text-red-400">
						{m.MARKETPLACE_NO_ORGANIZATION}
					</p>
				) : (
					<MarketplaceClaim provider={provider} organisationName={organisation.name} secretCommand={SECRET_STORE_COMMANDS[provider]} missing={missing === "1"} />
				)}
			</div>
		</main>
	);
}
