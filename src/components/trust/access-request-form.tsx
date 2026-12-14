"use client";

import Script from "next/script";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/base/buttons/button";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { Input } from "@/components/base/input/input";
import { TextArea } from "@/components/base/textarea/textarea";
import getMessage from "@/constants/messages";

// SHIELD: trust center — the access-request form. Shield360 Bot Check's
// widget (/bot-check/widget.js) holds the form until its check is done and
// adds its token as a hidden field, which is sent with the rest. Off, with an
// email address to write to instead, when no Bot Check site is configured.

const BOT_CHECK_FIELD = "s360-bot-check-response";

type Policy = { slug: string; title: string };

declare global {
	interface Window {
		s360BotCheck?: { render: (element: Element) => unknown; reset: (element: Element) => unknown };
	}
}

export default function AccessRequestForm({ policies, siteKey }: { policies: Policy[]; siteKey: string | null }) {
	const m = getMessage();
	const widget = useRef<HTMLDivElement>(null);
	const [name, setName] = useState("");
	const [email, setEmail] = useState("");
	const [company, setCompany] = useState("");
	const [reason, setReason] = useState("");
	const [chosen, setChosen] = useState<string[]>([]);
	const [nda, setNda] = useState(false);
	const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
	const [error, setError] = useState("");

	if (!siteKey) return <p className="mt-3 text-sm text-text-secondary">{m.TRUST_REQUEST_FORM_OFF(m.TRUST_SECURITY_EMAIL)}</p>;
	if (!policies.length) return <p className="mt-3 text-sm text-text-secondary">{m.TRUST_REQUEST_NONE_AVAILABLE}</p>;
	if (state === "sent") return <p className="mt-3 text-sm font-medium text-fg-success-primary" role="status">{m.TRUST_REQUEST_SENT}</p>;

	const toggle = (slug: string, on: boolean) => setChosen((list) => (on ? Array.from(new Set([...list, slug])) : list.filter((s) => s !== slug)));

	const submit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError("");
		if (!chosen.length) return setError(m.TRUST_REQUEST_CHOOSE);
		if (!nda) return setError(m.TRUST_REQUEST_NDA_REQUIRED);
		const form = new FormData(event.currentTarget);
		setState("sending");
		try {
			const response = await fetch("/api/trust/access-requests", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name,
					email,
					company,
					reason,
					policies: chosen,
					nda,
					website: form.get("website") ?? "",
					[BOT_CHECK_FIELD]: form.get(BOT_CHECK_FIELD) ?? "",
				}),
			});
			const body = (await response.json().catch(() => ({}))) as { err?: string };
			if (!response.ok) {
				setError(body.err || m.TRUST_REQUEST_FAILED);
				setState("idle");
				// Each token works once.
				if (widget.current) window.s360BotCheck?.reset(widget.current);
				return;
			}
			setState("sent");
		} catch {
			setError(m.TRUST_REQUEST_FAILED);
			setState("idle");
		}
	};

	return (
		<form onSubmit={submit} className="mt-4 grid gap-4" noValidate>
			<Script src="/bot-check/widget.js" strategy="afterInteractive" onLoad={() => widget.current && window.s360BotCheck?.render(widget.current)} />
			<div className="grid gap-4 sm:grid-cols-2">
				<Input label={m.TRUST_REQUEST_NAME} name="name" autoComplete="name" value={name} onChange={setName} isRequired maxLength={120} />
				<Input label={m.TRUST_REQUEST_EMAIL} name="email" type="email" autoComplete="email" value={email} onChange={setEmail} isRequired maxLength={254} />
				<Input label={m.TRUST_REQUEST_COMPANY} name="company" autoComplete="organization" value={company} onChange={setCompany} isRequired maxLength={160} />
			</div>
			<fieldset className="grid gap-2">
				<legend className="mb-1 text-sm font-medium text-text-secondary">{m.TRUST_REQUEST_POLICIES}</legend>
				{policies.map((policy) => (
					<Checkbox key={policy.slug} label={policy.title} isSelected={chosen.includes(policy.slug)} onChange={(on) => toggle(policy.slug, on)} />
				))}
			</fieldset>
			<TextArea label={m.TRUST_REQUEST_REASON} name="reason" value={reason} onChange={setReason} rows={3} maxLength={1000} />
			{/* People never see this field; a bot that fills every input fills it too. */}
			<input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] h-px w-px opacity-0" defaultValue="" />
			<Checkbox label={m.TRUST_REQUEST_NDA_LABEL} isSelected={nda} onChange={setNda} />
			<div ref={widget} className="s360-bot-check" data-sitekey={siteKey} data-size="flexible" />
			{error && (
				<p className="text-sm text-fg-error-primary" role="alert">
					{error}
				</p>
			)}
			<p className="text-xs text-tertiary">{m.TRUST_REQUEST_PRIVACY}</p>
			<div>
				<Button type="submit" size="md" isLoading={state === "sending"} showTextWhileLoading>
					{state === "sending" ? m.TRUST_REQUEST_SENDING : m.TRUST_REQUEST_SUBMIT}
				</Button>
			</div>
		</form>
	);
}
