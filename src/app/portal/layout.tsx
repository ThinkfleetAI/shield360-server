import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import getMessage from "@/constants/messages";
import { portalEnabled } from "@/lib/portal/access";
import { isPortalHostRequest } from "@/lib/portal/host";

// SHIELD: customer portal — every portal page. Exists only in the cloud
// edition with SHIELD360_PORTAL_HOST set, and only on that host (the
// middleware already 404s /portal elsewhere; this repeats it on the server).

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
	title: getMessage().PORTAL_PAGE_TITLE,
	description: getMessage().PORTAL_PAGE_DESCRIPTION,
	robots: { index: false, follow: false },
};

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
	if (!portalEnabled() || !isPortalHostRequest(await headers())) notFound();
	return children;
}
