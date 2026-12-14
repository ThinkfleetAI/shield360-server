"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { signIn } from "next-auth/react";
import { DEFAULT_LOGGED_IN_ROUTE } from "@/constants/route";
import getMessage from "@/constants/messages";

/**
 * SHIELD: SAML — where the ACS sends somebody after an accepted response.
 *
 * The URL carries a one-minute, single-use code, not a session; the `saml`
 * provider redeems it on the server. `state` is the page they asked for,
 * honoured only as a path on this site.
 */
function Complete() {
	const m = getMessage();
	const params = useSearchParams();
	const [error, setError] = useState("");
	// Strict mode runs effects twice in development, and the code is single-use.
	const redeemed = useRef(false);

	useEffect(() => {
		if (redeemed.current) return;
		redeemed.current = true;
		const code = params.get("code");
		if (!code) {
			setError(m.SAML_ERROR_FAILED);
			return;
		}
		const state = params.get("state") || "";
		const callbackUrl = state.startsWith("/") && !state.startsWith("//") ? state : DEFAULT_LOGGED_IN_ROUTE;
		signIn("saml", { code, redirect: false })
			.then((result) => {
				if (!result || result.error) {
					setError(m.SAML_ERROR_FAILED);
					return;
				}
				window.location.replace(callbackUrl);
			})
			.catch(() => setError(m.SAML_ERROR_FAILED));
	}, [params, m]);

	return (
		<div className="flex flex-col items-center justify-center gap-3 text-center">
			{error ? (
				<>
					<p role="alert" className="text-sm text-stone-600 dark:text-stone-300">{error}</p>
					<button type="button" className="text-sm underline" onClick={() => window.location.replace("/auth/saml")}>
						{m.SAML_TRY_AGAIN}
					</button>
				</>
			) : (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.AUTH_SIGNING_IN}</p>
			)}
		</div>
	);
}

export default function SamlComplete() {
	return (
		<Suspense fallback={null}>
			<Complete />
		</Suspense>
	);
}
