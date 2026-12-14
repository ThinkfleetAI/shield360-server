import type { Metadata } from "next";
import { notFound } from "next/navigation";
import getMessage from "@/constants/messages";
import { opsConsoleEnabled } from "@/lib/ops/config";

// SHIELD: operator console — every /ops page. Exists only on the provider's
// own console deployment (SHIELD360_OPS_CONSOLE=1); a 404 anywhere else. The
// pages are shells: every number comes from /api/ops routes, which check the
// staff member, their second factor and the console flag on each request.

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
	title: getMessage().OPS_PAGE_TITLE,
	robots: { index: false, follow: false },
};

export default function OpsLayout({ children }: { children: React.ReactNode }) {
	if (!opsConsoleEnabled()) notFound();
	return <div className="min-h-screen bg-stone-50 text-stone-900 dark:bg-stone-950 dark:text-stone-100">{children}</div>;
}
