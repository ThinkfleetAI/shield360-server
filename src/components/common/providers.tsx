"use client";

import { SessionProvider } from "next-auth/react";
import type { Session } from "next-auth";
import { ReactNode } from "react";

interface ProvidersProps {
	children: ReactNode;
	// SHIELD: customer portal — null on the portal host, so the SaaS session
	// is never fetched there (/api/auth is not served on that host).
	session?: Session | null;
}

export default function Providers({ children, session }: ProvidersProps) {
	return <SessionProvider session={session}>{children}</SessionProvider>;
}
