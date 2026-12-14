"use client";

/**
 * SHIELD: cloud marketplaces — the claim step of the landing page: which
 * organization the purchase goes to, the claim, then the Edge enrollment
 * token (shown once) with the command that puts it in the cloud's secret
 * store, where the Edge image reads it at first boot. The route authorizes.
 */

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { MarketplaceProvider } from "@/lib/base316/marketplace/landing";

type Claimed = { status: string; billedThrough: string; enrollment: { token: string; expiresAt: string } | null };

export default function MarketplaceClaim({ provider, organisationName, secretCommand, missing }: { provider: MarketplaceProvider; organisationName: string; secretCommand: string; missing: boolean }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [done, setDone] = useState<Claimed | null>(null);

	const claim = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await fetch(`/api/marketplace/${provider}/claim`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
			const body = (await res.json().catch(() => ({}))) as Partial<Claimed> & { err?: string };
			if (!res.ok) setError(body.err || m.OPERATION_FAILED);
			else setDone(body as Claimed);
		} catch {
			setError(m.OPERATION_FAILED);
		} finally {
			setBusy(false);
		}
	};

	if (done) {
		return (
			<section className="flex flex-col gap-3" aria-label={m.MARKETPLACE_DONE_TITLE}>
				<p className="text-sm text-stone-700 dark:text-stone-300">{m.MARKETPLACE_DONE(provider, organisationName, done.status)}</p>
				{done.enrollment ? (
					<>
						<h2 className="text-sm font-semibold">{m.MARKETPLACE_TOKEN_TITLE}</h2>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.MARKETPLACE_TOKEN_HINT(provider, done.enrollment.expiresAt.slice(0, 10))}</p>
						<code className="block break-all rounded bg-stone-100 p-2 font-mono text-xs dark:bg-stone-900" data-testid="marketplace-token">
							{done.enrollment.token}
						</code>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.MARKETPLACE_COMMAND_HINT}</p>
						<code className="block break-all rounded bg-stone-100 p-2 font-mono text-xs dark:bg-stone-900" data-testid="marketplace-command">
							{secretCommand}
						</code>
					</>
				) : (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.MARKETPLACE_NO_TOKEN}</p>
				)}
				<a className="text-sm font-medium text-primary underline" href="/settings/billing">
					{m.MARKETPLACE_TO_BILLING}
				</a>
			</section>
		);
	}

	return (
		<section className="flex flex-col gap-3">
			{missing ? (
				<p role="alert" className="text-sm text-amber-700 dark:text-amber-400">
					{m.MARKETPLACE_NO_PURCHASE}
				</p>
			) : null}
			<p className="text-sm text-stone-700 dark:text-stone-300">{m.MARKETPLACE_ATTACH(provider, organisationName)}</p>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MARKETPLACE_ATTACH_HINT}</p>
			{error ? (
				<p role="alert" className="text-sm text-red-600 dark:text-red-400">
					{error}
				</p>
			) : null}
			<div>
				<Button onClick={claim} disabled={busy || missing}>
					{busy && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
					{m.MARKETPLACE_CLAIM}
				</Button>
			</div>
		</section>
	);
}
