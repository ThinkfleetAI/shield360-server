"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { signIn } from "next-auth/react";
import { DEFAULT_LOGGED_IN_ROUTE } from "@/constants/route";
import getMessage from "@/constants/messages";

/**
 * Where Base316 returns somebody after its hosted sign-in page.
 *
 * The redirect carries a one-minute authorization code, not a session. The
 * code is handed to the `base316` provider, which redeems it on the server
 * with the secret key — which is what stops a code lifted from this URL being
 * worth anything to whoever took it.
 */
function Callback() {
	const router = useRouter();
	const params = useSearchParams();
	const [error, setError] = useState<string>("");
	// Strict mode mounts effects twice in development, and the code is
	// single-use: the second exchange would fail and show a false error.
	const redeemed = useRef(false);
	const m = getMessage();

	useEffect(() => {
		if (redeemed.current) return;
		redeemed.current = true;

		const code = params.get("code");
		const failed = params.get("error");

		if (failed || !code) {
			setError(failed || m.AUTH_ERROR_BASE316);
			return;
		}

		// `state` came back through a redirect anyone can craft, so only a path
		// on this origin is honoured — otherwise a successful sign-in could be
		// used to land somebody on another site.
		const returned = params.get("state") || "";
		const callbackUrl =
			returned.startsWith("/") && !returned.startsWith("//")
				? returned
				: DEFAULT_LOGGED_IN_ROUTE;

		signIn("base316", { code, redirect: false })
			.then((result) => {
				if (result?.error) {
					setError(m.AUTH_ERROR_BASE316);
					return;
				}
				window.location.replace(callbackUrl);
			})
			.catch(() => setError(m.AUTH_ERROR_BASE316));
	}, [params, router, m]);

	return (
		<div className="flex flex-col items-center justify-center gap-3 text-center">
			{error ? (
				<>
					<p className="text-sm text-stone-600 dark:text-stone-300">{error}</p>
					<button
						type="button"
						className="text-sm underline"
						onClick={() => window.location.replace("/login")}
					>
						{m.AUTH_SIGN_IN}
					</button>
				</>
			) : (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.AUTH_SIGNING_IN}</p>
			)}
		</div>
	);
}

export default function AuthCallback() {
	return (
		<Suspense fallback={null}>
			<Callback />
		</Suspense>
	);
}
