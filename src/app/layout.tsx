import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
// SHIELD: customer portal — the portal host has no SaaS session to fetch.
import { isPortalHostRequest } from "@/lib/portal/host";
import localFont from "next/font/local";
import "./globals.css";
import { Toaster } from "@/components/ui/sonner";
import Providers from "@/components/common/providers";
// SHIELD: self-monitoring — the console measures its own page speed.
import SelfMonitoringScript from "@/components/common/self-monitoring-script";
import { selfMonitoringScript } from "@/lib/self-monitoring/config";

const inter = localFont({
	src: "../../public/fonts/Inter.ttf",
	variable: "--font-inter",
	weight: "100 900",
	display: "swap",
});

export const metadata: Metadata = {
	title: "Shield360 | AI Observability and Governance",
	description:
		"Observability, evaluation and governance for AI agents and LLM applications.",
};

export default async function RootLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	// SHIELD: Next.js 15 — request APIs are async.
	const cookieStore = await cookies();
	const theme = cookieStore.get("theme");
	const portal = isPortalHostRequest(await headers());

	return (
		<html lang="en" className={`scroll-smooth ${theme?.value || ""}`}>
			{/* bg-[linear-gradient(360deg,rgba(243,108,6,0.7)_0%,white_25%)] dark:bg-[linear-gradient(360deg,rgba(243,108,6,0.8)_0%,black_25%)] */}
			<body className={`${inter.className} bg-stone-50 text-stone-900 dark:bg-stone-950 dark:text-stone-100`}>
				{/* The portal host is another origin, not on the console's key. */}
				<SelfMonitoringScript settings={portal ? null : selfMonitoringScript()} />
				<Providers session={portal ? null : undefined}>
					{children}
					<Toaster position="bottom-right" />
				</Providers>
			</body>
		</html>
	);
}
