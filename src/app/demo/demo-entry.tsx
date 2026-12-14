"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { signIn, signOut } from "next-auth/react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { DEFAULT_LOGGED_IN_ROUTE } from "@/constants/route";
import { DEMO_PROVIDER_ID } from "@/lib/demo/provider";

type State = "idle" | "signing-in" | "failed";

export default function DemoEntry({
	signedInElsewhere,
	pass = null,
	gateUrl = null,
}: {
	signedInElsewhere: boolean;
	/** SHIELD: gated demo — the visitor's demo pass, sent to the sign-in. */
	pass?: string | null;
	/** SHIELD: gated demo — where to get a new link when this one fails. */
	gateUrl?: string | null;
}) {
	const m = getMessage();
	const [state, setState] = useState<State>(signedInElsewhere ? "idle" : "signing-in");
	const started = useRef(false);

	const enter = useCallback(async () => {
		setState("signing-in");
		try {
			if (signedInElsewhere) await signOut({ redirect: false });
			const result = await signIn(DEMO_PROVIDER_ID, { redirect: false, ...(pass ? { pass } : {}) });
			if (!result || result.error || !result.ok) {
				setState("failed");
				return;
			}
			// A full navigation, so the app shell loads with the new session.
			window.location.assign(DEFAULT_LOGGED_IN_ROUTE);
		} catch {
			setState("failed");
		}
	}, [signedInElsewhere, pass]);

	useEffect(() => {
		// Straight in for a visitor with no account here; somebody signed in to
		// their own account is asked first, since this signs them out of it.
		if (signedInElsewhere || started.current) return;
		started.current = true;
		void enter();
	}, [enter, signedInElsewhere]);

	return (
		<main className="flex min-h-screen items-center justify-center px-4">
			<div className="flex w-full max-w-md flex-col items-center gap-4 text-center">
				<h1 className="text-2xl font-semibold">{m.DEMO_PAGE_TITLE}</h1>
				<p className="text-sm text-stone-600 dark:text-stone-400">{m.DEMO_PAGE_DESCRIPTION}</p>
				{state === "signing-in" ? (
					<p role="status" className="flex items-center gap-2 text-sm">
						<Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
						{m.DEMO_PAGE_SIGNING_IN}
					</p>
				) : (
					<>
						{state === "failed" ? (
							<p role="alert" className="text-sm text-red-700 dark:text-red-300">
								{gateUrl ? m.DEMO_PAGE_PASS_INVALID : m.DEMO_PAGE_FAILED}
							</p>
						) : signedInElsewhere ? (
							<p className="text-sm text-stone-600 dark:text-stone-400">{m.DEMO_PAGE_SIGNED_IN_ELSEWHERE}</p>
						) : null}
						{state === "failed" && gateUrl ? (
							<Button asChild>
								<a href={gateUrl}>{m.DEMO_PAGE_GET_LINK}</a>
							</Button>
						) : (
							<Button onClick={() => void enter()}>
								{state === "failed" ? m.DEMO_PAGE_RETRY : m.DEMO_PAGE_ENTER}
							</Button>
						)}
					</>
				)}
			</div>
		</main>
	);
}
