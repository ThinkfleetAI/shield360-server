"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { portalApi, PortalApiError } from "@/components/portal/api";
import { PortalAuthFrame } from "@/components/portal/shell";
import { PortalField, PortalFailed } from "@/components/portal/states";
import type { PortalSsoErrorCode } from "@/lib/portal/sso/types";

// SHIELD: customer portal — signed-out pages: sign in (password or emailed
// link), forgot password, and the pages emailed links open (sign-in link,
// invitation, password reset). A link's page waits for a click before it
// spends the token, so a mail scanner opening the link does not sign anyone
// in or use the link up.

const goHome = () => window.location.assign("/home");

const errorText = (error: unknown) => (error instanceof Error ? error.message : getMessage().PORTAL_LOAD_FAILED);

function Notice({ children }: { children: string }) {
	return (
		<p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
			{children}
		</p>
	);
}

export function SignInForm({ ssoError = null }: { ssoError?: PortalSsoErrorCode | null }) {
	const m = getMessage();
	// SHIELD: portal SSO — "sso" signs in through the company's identity provider.
	const [mode, setMode] = useState<"password" | "link" | "sso">("password");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(ssoError ? m.PORTAL_SSO_ERROR(ssoError) : null);
	const [sent, setSent] = useState(false);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			if (mode === "sso") {
				const found = await portalApi<{ loginUrl: string } | null>("/api/portal/sso/discover", { method: "POST", json: { email } });
				if (!found?.loginUrl) {
					setError(m.PORTAL_SSO_NOT_FOUND);
					setBusy(false);
					return;
				}
				window.location.assign(found.loginUrl);
				return;
			}
			if (mode === "password") {
				await portalApi("/api/portal/auth/login", { method: "POST", json: { email, password } });
				goHome();
				return;
			}
			await portalApi("/api/portal/auth/magic-link", { method: "POST", json: { email } });
			setSent(true);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	return (
		<PortalAuthFrame title={m.PORTAL_SIGN_IN_TITLE} description={m.PORTAL_SIGN_IN_DESCRIPTION}>
			{sent ? (
				<Notice>{m.PORTAL_LINK_SENT}</Notice>
			) : (
				<form onSubmit={submit} className="flex flex-col gap-4" noValidate>
					<PortalField label={m.PORTAL_EMAIL_LABEL} htmlFor="portal-email">
						<Input id="portal-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
					</PortalField>
					{mode === "password" ? (
						<PortalField label={m.PORTAL_PASSWORD_LABEL} htmlFor="portal-password">
							<Input id="portal-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
						</PortalField>
					) : null}
					{error ? <PortalFailed message={error} /> : null}
					<Button type="submit" disabled={busy || !email || (mode === "password" && !password)}>
						{busy ? m.PORTAL_WORKING : mode === "password" ? m.PORTAL_SIGN_IN_SUBMIT : mode === "sso" ? m.PORTAL_SSO_CONTINUE : m.PORTAL_SEND_LINK}
					</Button>
					{mode === "sso" ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.PORTAL_SSO_HELP}</p> : null}
					<div className="flex flex-wrap justify-between gap-2 text-sm">
						<button type="button" className="text-orange-700 hover:underline dark:text-orange-400" onClick={() => { setMode(mode === "password" ? "link" : "password"); setError(null); }}>
							{mode === "password" ? m.PORTAL_USE_LINK : m.PORTAL_USE_PASSWORD}
						</button>
						<Link href="/forgot-password" className="text-stone-600 hover:underline dark:text-stone-400">
							{m.PORTAL_FORGOT_LINK}
						</Link>
					</div>
					{mode !== "sso" ? (
						<div className="border-t border-stone-200 pt-4 dark:border-stone-800">
							<Button type="button" variant="outline" className="w-full" onClick={() => { setMode("sso"); setError(null); }}>
								{m.PORTAL_SSO_SIGN_IN}
							</Button>
						</div>
					) : null}
				</form>
			)}
			<p className="mt-4 text-sm text-stone-600 dark:text-stone-400">
				{m.PORTAL_REQUEST_ACCESS_PROMPT}{" "}
				<Link href="/request-access" className="text-orange-700 hover:underline dark:text-orange-400">
					{m.PORTAL_REQUEST_ACCESS_LINK}
				</Link>
			</p>
		</PortalAuthFrame>
	);
}

export function ForgotPasswordForm() {
	const m = getMessage();
	const [email, setEmail] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sent, setSent] = useState(false);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await portalApi("/api/portal/auth/forgot-password", { method: "POST", json: { email } });
			setSent(true);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};
	return (
		<PortalAuthFrame title={m.PORTAL_FORGOT_TITLE} description={m.PORTAL_FORGOT_DESCRIPTION}>
			{sent ? (
				<Notice>{m.PORTAL_RESET_SENT}</Notice>
			) : (
				<form onSubmit={submit} className="flex flex-col gap-4" noValidate>
					<PortalField label={m.PORTAL_EMAIL_LABEL} htmlFor="portal-forgot-email">
						<Input id="portal-forgot-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
					</PortalField>
					{error ? <PortalFailed message={error} /> : null}
					<Button type="submit" disabled={busy || !email}>
						{busy ? m.PORTAL_WORKING : m.PORTAL_SEND_RESET}
					</Button>
				</form>
			)}
			<p className="mt-4 text-sm">
				<Link href="/sign-in" className="text-stone-600 hover:underline dark:text-stone-400">
					{m.PORTAL_BACK_TO_SIGN_IN}
				</Link>
			</p>
		</PortalAuthFrame>
	);
}

type RedeemPurpose = "magic_link" | "invite" | "password_reset";

/** The page an emailed link opens. `token` comes from the link's query string. */
export function RedeemForm({ purpose, token }: { purpose: RedeemPurpose; token: string | null }) {
	const m = getMessage();
	const [password, setPassword] = useState("");
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const copy = {
		magic_link: { title: m.PORTAL_MAGIC_TITLE, description: m.PORTAL_MAGIC_DESCRIPTION, submit: m.PORTAL_MAGIC_SUBMIT },
		invite: { title: m.PORTAL_INVITE_TITLE, description: m.PORTAL_INVITE_DESCRIPTION, submit: m.PORTAL_INVITE_SUBMIT },
		password_reset: { title: m.PORTAL_RESET_TITLE, description: m.PORTAL_RESET_DESCRIPTION, submit: m.PORTAL_RESET_SUBMIT },
	}[purpose];

	if (!token) {
		return (
			<PortalAuthFrame title={copy.title}>
				<PortalFailed message={m.PORTAL_LINK_INVALID} />
				<p className="mt-4 text-sm">
					<Link href="/sign-in" className="text-stone-600 hover:underline dark:text-stone-400">
						{m.PORTAL_BACK_TO_SIGN_IN}
					</Link>
				</p>
			</PortalAuthFrame>
		);
	}

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await portalApi("/api/portal/auth/redeem", {
				method: "POST",
				json: { purpose, token, ...(password ? { password } : {}), ...(purpose === "invite" && name ? { name } : {}) },
			});
			goHome();
		} catch (err) {
			setError(err instanceof PortalApiError ? err.message : errorText(err));
			setBusy(false);
		}
	};

	return (
		<PortalAuthFrame title={copy.title} description={copy.description}>
			<form onSubmit={submit} className="flex flex-col gap-4" noValidate>
				{purpose === "invite" ? (
					<PortalField label={m.PORTAL_NAME_LABEL} htmlFor="portal-invite-name">
						<Input id="portal-invite-name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
					</PortalField>
				) : null}
				{purpose !== "magic_link" ? (
					<PortalField
						label={purpose === "invite" ? m.PORTAL_PASSWORD_OPTIONAL_LABEL : m.PORTAL_NEW_PASSWORD_LABEL}
						htmlFor="portal-new-password"
						help={m.PORTAL_PASSWORD_HELP}
					>
						<Input id="portal-new-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
					</PortalField>
				) : null}
				{error ? <PortalFailed message={error} /> : null}
				<Button type="submit" disabled={busy || (purpose === "password_reset" && !password)}>
					{busy ? m.PORTAL_WORKING : copy.submit}
				</Button>
			</form>
		</PortalAuthFrame>
	);
}
