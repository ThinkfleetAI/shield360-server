"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { portalApi } from "@/components/portal/api";
import { PortalAuthFrame } from "@/components/portal/shell";
import { PortalField, PortalFailed } from "@/components/portal/states";

// SHIELD: customer portal — "Request access" (portal host: /request-access).
// Public. The answer is always the same thanks; a super admin reviews the
// request, and nothing is created until they approve it. The "website" field
// is a honeypot: hidden from people, filled by form bots, dropped server-side.

export const REQUEST_LIMITS = { name: 120, company: 200, message: 2000 } as const;

export function RequestAccessForm() {
	const m = getMessage();
	const [name, setName] = useState("");
	const [email, setEmail] = useState("");
	const [company, setCompany] = useState("");
	const [message, setMessage] = useState("");
	const [website, setWebsite] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sent, setSent] = useState(false);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await portalApi("/api/portal/auth/request-access", { method: "POST", json: { name, email, company, message, website } });
			setSent(true);
		} catch (err) {
			setError(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<PortalAuthFrame title={m.PORTAL_REQUEST_ACCESS_TITLE} description={m.PORTAL_REQUEST_ACCESS_DESCRIPTION}>
			{sent ? (
				<p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
					{m.PORTAL_REQUEST_THANKS}
				</p>
			) : (
				<form onSubmit={submit} className="flex flex-col gap-4" noValidate>
					<PortalField label={m.PORTAL_NAME_LABEL} htmlFor="portal-request-name">
						<Input id="portal-request-name" autoComplete="name" maxLength={REQUEST_LIMITS.name} value={name} onChange={(e) => setName(e.target.value)} />
					</PortalField>
					<PortalField label={m.PORTAL_REQUEST_WORK_EMAIL_LABEL} htmlFor="portal-request-email">
						<Input id="portal-request-email" type="email" autoComplete="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
					</PortalField>
					<PortalField label={m.PORTAL_REQUEST_COMPANY_LABEL} htmlFor="portal-request-company">
						<Input id="portal-request-company" autoComplete="organization" maxLength={REQUEST_LIMITS.company} value={company} onChange={(e) => setCompany(e.target.value)} />
					</PortalField>
					<PortalField label={m.PORTAL_REQUEST_MESSAGE_LABEL} htmlFor="portal-request-message" help={m.PORTAL_REQUEST_MESSAGE_HELP}>
						<Textarea id="portal-request-message" rows={4} maxLength={REQUEST_LIMITS.message} value={message} onChange={(e) => setMessage(e.target.value)} />
					</PortalField>
					{/* Honeypot: off-screen and out of the tab order, so only a bot fills it. */}
					<div aria-hidden="true" className="absolute left-[-10000px] h-px w-px overflow-hidden">
						<label htmlFor="portal-request-website">{m.PORTAL_REQUEST_HONEYPOT_LABEL}</label>
						<input id="portal-request-website" name="website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
					</div>
					{error ? <PortalFailed message={error} /> : null}
					<Button type="submit" disabled={busy || !name.trim() || !email.trim() || !company.trim()}>
						{busy ? m.PORTAL_WORKING : m.PORTAL_REQUEST_SUBMIT}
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
