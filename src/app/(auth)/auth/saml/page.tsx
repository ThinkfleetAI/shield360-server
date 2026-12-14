"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";

/**
 * SHIELD: SAML — sign in through your organisation's identity provider.
 *
 * The email's domain finds the organisation (only domains it has verified),
 * and the browser is sent to that organisation's provider. Errors from the
 * ACS come back here as ?error=<code>.
 */
function samlErrors(): Record<string, string> {
	const m = getMessage();
	return {
		SamlFailed: m.SAML_ERROR_FAILED,
		SamlNotConfigured: m.SAML_ERROR_NOT_CONFIGURED,
		SamlIdpInitiatedDisabled: m.SAML_ERROR_IDP_INITIATED,
		SamlUnverifiedDomain: m.SAML_ERROR_UNVERIFIED_DOMAIN,
		SamlDeactivated: m.SAML_ERROR_DEACTIVATED,
		SamlNoSeat: m.SAML_ERROR_NO_SEAT,
		NotInvited: m.AUTH_ERROR_NOT_INVITED,
	};
}

function SamlSignIn() {
	const m = getMessage();
	const params = useSearchParams();
	const code = params.get("error");
	const [error, setError] = useState<string>(code ? samlErrors()[code] || m.SAML_ERROR_FAILED : "");
	const [busy, setBusy] = useState(false);

	const submit = async (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const email = String(new FormData(event.currentTarget).get("email") || "").trim();
		if (!email) return;
		setBusy(true);
		setError("");
		try {
			const res = await fetch("/api/auth/saml/discover", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email }),
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok) {
				setError(body?.err || m.SAML_ERROR_FAILED);
				return;
			}
			const loginUrl: string | undefined = body?.data?.loginUrl;
			if (!loginUrl) {
				setError(m.SAML_NO_PROVIDER);
				return;
			}
			const callbackUrl = params.get("callbackUrl");
			const target = new URL(loginUrl, window.location.origin);
			if (callbackUrl && callbackUrl.startsWith("/") && !callbackUrl.startsWith("//")) target.searchParams.set("callbackUrl", callbackUrl);
			window.location.assign(target.toString());
		} catch {
			setError(m.SAML_ERROR_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="mx-auto grid w-[350px] gap-6 text-stone-900 dark:text-stone-100">
			<div className="grid gap-2 text-center">
				<h1 className="text-lg font-semibold">{m.SAML_SIGN_IN_TITLE}</h1>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.SAML_SIGN_IN_HINT}</p>
			</div>
			{error && (
				<div role="alert" className="rounded-md bg-red-50 p-3 text-center text-xs text-red-600 dark:bg-red-950/30 dark:text-red-400">
					{error}
				</div>
			)}
			<form onSubmit={submit} className="grid gap-4">
				<div className="grid gap-2">
					<Label htmlFor="saml-email">{m.AUTH_EMAIL}</Label>
					<Input id="saml-email" name="email" type="email" autoComplete="email" placeholder={m.AUTH_EMAIL_PLACEHOLDER} required className="ph-no-capture" />
				</div>
				<Button type="submit" disabled={busy} className="w-full rounded-full">
					{busy ? m.AUTH_SIGNING_IN : m.SAML_CONTINUE}
				</Button>
			</form>
			<div className="text-center text-sm">
				<Link href="/login" className="underline text-primary">
					{m.SAML_BACK_TO_SIGN_IN}
				</Link>
			</div>
		</div>
	);
}

export default function SamlSignInPage() {
	return (
		<Suspense fallback={null}>
			<SamlSignIn />
		</Suspense>
	);
}
