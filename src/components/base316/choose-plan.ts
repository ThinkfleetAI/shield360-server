"use client";

import { toast } from "sonner";
import getMessage from "@/constants/messages";

/**
 * SHIELD: plans — what "Choose" does. The server changes the plan or starts
 * checkout (api/billing/purchase), so checkout returns to the billing page
 * Base316 allows and a refusal says why, rather than "Request failed with 400".
 */
export async function choosePlan(planVersionId: string): Promise<void> {
	const m = getMessage();
	let body: { data?: { status?: string; url?: string; effectiveAt?: string | null }; err?: string } = {};
	try {
		const res = await fetch("/api/billing/purchase", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ planVersionId }),
		});
		body = await res.json().catch(() => ({}));
	} catch {
		body = { err: m.BILLING_PURCHASE_UNAVAILABLE };
	}
	const outcome = body.data;
	if (outcome?.status === "checkout" && outcome.url) {
		window.location.assign(outcome.url);
		return;
	}
	if (outcome?.status === "scheduled") {
		toast.success(m.BILLING_PURCHASE_SCHEDULED(outcome.effectiveAt ? new Date(outcome.effectiveAt).toLocaleDateString() : null));
		return;
	}
	if (outcome?.status === "changed") {
		toast.success(m.BILLING_PURCHASE_CHANGED);
		window.location.reload();
		return;
	}
	toast.error(body.err || m.BILLING_PURCHASE_UNAVAILABLE);
}
