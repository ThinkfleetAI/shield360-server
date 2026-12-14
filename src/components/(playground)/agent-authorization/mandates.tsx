"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { MandateView, PaymentView } from "@/lib/platform/agent-authorization/mandates/store";
import type { Person } from "@/lib/platform/agent-authorization/overview";
import { Chip, INPUT, MUTED, ROW, SECTION_CLASSES, TABLE, TD, TH, THEAD, callAuthz, day, personName, when } from "./shared";

// SHIELD: agent mandates — a person's bounded authority for the agent to pay
// for them, the payments made under it, and the ones waiting for a yes. The
// buttons follow what the server says the viewer may do; it checks again.

type MandatesView = { mandates: MandateView[]; payments: PaymentView[]; people: Record<string, Person>; userId: string; canManage: boolean; canApprove: boolean; auditor: boolean };

/** The currency's minor-unit digits (2 for USD, 0 for JPY). */
function digitsOf(currency: string): number {
	try {
		return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
	} catch {
		return 2;
	}
}

export function formatMinor(amountMinor: number, currency: string): string {
	const digits = digitsOf(currency);
	try {
		return new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amountMinor / 10 ** digits);
	} catch {
		return `${(amountMinor / 10 ** digits).toFixed(digits)} ${currency}`;
	}
}

/** "19.99" in USD → 1999; null when it is not an amount in that currency. */
export function toMinor(text: string, currency: string): number | null {
	const digits = digitsOf(currency);
	const value = text.trim().replace(/,/g, "");
	const pattern = digits > 0 ? new RegExp(`^\\d+(\\.\\d{1,${digits}})?$`) : /^\d+$/;
	if (!pattern.test(value)) return null;
	const [whole, frac = ""] = value.split(".");
	return Number(whole) * 10 ** digits + Number(frac.padEnd(digits, "0") || 0);
}

const STATUS_TONE: Record<string, "ok" | "warn" | "neutral"> = { active: "ok", authorized: "ok", approved: "ok", pending: "warn" };

function NewMandate({ agentId, onDone }: { agentId: string; onDone: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState({ purpose: "", currency: "USD", perPayment: "", total: "", approvalAbove: "", counterparties: "", days: "30" });
	const [busy, setBusy] = useState(false);
	const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [key]: e.target.value });
	const submit = async () => {
		const currency = form.currency.trim().toUpperCase();
		const perPaymentMinor = toMinor(form.perPayment, currency);
		const totalMinor = toMinor(form.total, currency);
		const approvalAboveMinor = form.approvalAbove.trim() ? toMinor(form.approvalAbove, currency) : null;
		if (perPaymentMinor === null || totalMinor === null || (form.approvalAbove.trim() && approvalAboveMinor === null)) {
			toast.error(m.AGENT_MANDATE_INVALID_AMOUNTS);
			return;
		}
		setBusy(true);
		try {
			await callAuthz(`/api/agent-authorization/agents/${encodeURIComponent(agentId)}/mandates`, {
				method: "POST",
				body: JSON.stringify({
					purpose: form.purpose,
					currency,
					perPaymentMinor,
					totalMinor,
					approvalAboveMinor,
					counterparties: form.counterparties,
					expiresInDays: Number(form.days),
				}),
			});
			toast.success(m.AGENT_MANDATE_CREATED);
			setForm({ ...form, purpose: "", perPayment: "", total: "", approvalAbove: "", counterparties: "" });
			onDone();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className={SECTION_CLASSES}>
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.AGENT_MANDATE_NEW_TITLE}</h3>
			<p className={MUTED}>{m.AGENT_MANDATE_NEW_HINT}</p>
			<div className="grid gap-2 sm:grid-cols-2">
				<label className="flex flex-col gap-1 text-xs sm:col-span-2">
					{m.AGENT_MANDATE_FIELD_PURPOSE}
					<input className={INPUT} value={form.purpose} onChange={set("purpose")} placeholder={m.AGENT_MANDATE_FIELD_PURPOSE_PLACEHOLDER} maxLength={500} />
				</label>
				<label className="flex flex-col gap-1 text-xs">
					{m.AGENT_MANDATE_FIELD_CURRENCY}
					<input className={INPUT} value={form.currency} onChange={set("currency")} maxLength={3} />
				</label>
				<label className="flex flex-col gap-1 text-xs">
					{m.AGENT_MANDATE_FIELD_DAYS}
					<input className={INPUT} type="number" min={1} max={90} value={form.days} onChange={set("days")} />
				</label>
				<label className="flex flex-col gap-1 text-xs">
					{m.AGENT_MANDATE_FIELD_PER_PAYMENT}
					<input className={INPUT} inputMode="decimal" value={form.perPayment} onChange={set("perPayment")} placeholder="50.00" />
				</label>
				<label className="flex flex-col gap-1 text-xs">
					{m.AGENT_MANDATE_FIELD_TOTAL}
					<input className={INPUT} inputMode="decimal" value={form.total} onChange={set("total")} placeholder="500.00" />
				</label>
				<label className="flex flex-col gap-1 text-xs">
					{m.AGENT_MANDATE_FIELD_APPROVAL_ABOVE}
					<input className={INPUT} inputMode="decimal" value={form.approvalAbove} onChange={set("approvalAbove")} placeholder={m.AGENT_MANDATE_FIELD_APPROVAL_ABOVE_PLACEHOLDER} />
				</label>
				<label className="flex flex-col gap-1 text-xs">
					{m.AGENT_MANDATE_FIELD_COUNTERPARTIES}
					<textarea className={INPUT} rows={2} value={form.counterparties} onChange={set("counterparties")} placeholder="shop.example.com, *.vendor.example" />
				</label>
			</div>
			<DemoReadOnly>
				<Button size="sm" className="w-fit" disabled={busy} onClick={submit}>
					{m.AGENT_MANDATE_CREATE}
				</Button>
			</DemoReadOnly>
		</div>
	);
}

export default function Mandates({ agentId, people: known, enrolled }: { agentId: string; people: Record<string, Person>; enrolled: boolean }) {
	const m = getMessage();
	const [view, setView] = useState<MandatesView | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			setView(await callAuthz<MandatesView>(`/api/agent-authorization/agents/${encodeURIComponent(agentId)}/mandates`));
		} catch (e) {
			setFailed((e as Error).message || m.AGENT_AUTHZ_LOAD_FAILED);
		}
	}, [agentId, m.AGENT_AUTHZ_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const act = async (key: string, path: string, init: RequestInit, done: string) => {
		setBusy(key);
		try {
			await callAuthz(path, init);
			toast.success(done);
			load();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(null);
		}
	};

	if (failed) {
		return (
			<div className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
				{failed}
				<Button size="sm" variant="outline" onClick={load}>
					{m.AGENT_AUTHZ_RETRY}
				</Button>
			</div>
		);
	}
	if (!view) return <p className={MUTED}>{m.AGENT_AUTHZ_LOADING}</p>;
	const people = { ...known, ...view.people };
	const mandateOf = new Map(view.mandates.map((d) => [d.id, d]));
	const pending = view.payments.filter((p) => p.status === "pending");

	return (
		<div className="flex flex-col gap-4">
			<p className="max-w-3xl text-xs text-stone-700 dark:text-stone-200">{m.AGENT_MANDATE_INTRO}</p>
			{!view.auditor && (enrolled ? <NewMandate agentId={agentId} onDone={load} /> : <p className={MUTED}>{m.AGENT_MANDATE_AGENT_NOT_ENROLLED}</p>)}

			{pending.length > 0 && (
				<div className="flex flex-col gap-2">
					<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.AGENT_MANDATE_PENDING_TITLE(pending.length)}</h3>
					<div className="overflow-x-auto rounded-md border border-amber-200 dark:border-amber-900">
						<table className={TABLE}>
							<thead className={THEAD}>
								<tr>
									<th className={TH}>{m.AGENT_MANDATE_COL_ASKED}</th>
									<th className={TH}>{m.AGENT_MANDATE_COL_AMOUNT}</th>
									<th className={TH}>{m.AGENT_MANDATE_COL_COUNTERPARTY}</th>
									<th className={TH}>{m.AGENT_MANDATE_COL_GRANTOR}</th>
									<th className={TH} />
								</tr>
							</thead>
							<tbody>
								{pending.map((p) => {
									const grantor = mandateOf.get(p.mandateId)?.grantorUserId;
									const mayDecide = !view.auditor && (grantor === view.userId || view.canApprove);
									return (
										<tr key={p.id} className={ROW}>
											<td className={`${TD} whitespace-nowrap`}>{when(p.createdAt)}</td>
											<td className={TD}>{formatMinor(p.amountMinor, p.currency)}</td>
											<td className={TD}>
												<span className="font-mono">{p.counterparty}</span>
												{p.reference && <div className={MUTED}>{p.reference}</div>}
											</td>
											<td className={TD}>{personName(people, grantor)}</td>
											<td className={TD}>
												{mayDecide ? (
													<div className="flex gap-1">
														<DemoReadOnly>
															<Button
																size="sm"
																disabled={busy === p.id}
																onClick={() => act(p.id, `/api/agent-authorization/mandates/payments/${p.id}`, { method: "POST", body: JSON.stringify({ decision: "approve" }) }, m.AGENT_MANDATE_APPROVED)}
															>
																{m.AGENT_AUTHZ_APPROVE}
															</Button>
														</DemoReadOnly>
														<DemoReadOnly>
															<Button
																size="sm"
																variant="outline"
																disabled={busy === p.id}
																onClick={() => act(p.id, `/api/agent-authorization/mandates/payments/${p.id}`, { method: "POST", body: JSON.stringify({ decision: "reject" }) }, m.AGENT_MANDATE_REJECTED)}
															>
																{m.AGENT_AUTHZ_REJECT}
															</Button>
														</DemoReadOnly>
													</div>
												) : (
													<span className={MUTED}>{m.AGENT_MANDATE_WAITING_FOR(personName(people, grantor))}</span>
												)}
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
				</div>
			)}

			<div className="flex flex-col gap-2">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.AGENT_MANDATE_LIST_TITLE}</h3>
				{!view.mandates.length ? (
					<p className={MUTED}>{m.AGENT_MANDATE_EMPTY}</p>
				) : (
					<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
						<table className={TABLE}>
							<thead className={THEAD}>
								<tr>
									<th className={TH}>{m.AGENT_MANDATE_COL_GRANTOR}</th>
									<th className={TH}>{m.AGENT_MANDATE_FIELD_PURPOSE}</th>
									<th className={TH}>{m.AGENT_MANDATE_COL_LIMITS}</th>
									<th className={TH}>{m.AGENT_MANDATE_COL_USED}</th>
									<th className={TH}>{m.AGENT_MANDATE_FIELD_COUNTERPARTIES}</th>
									<th className={TH}>{m.AGENT_MANDATE_COL_STATUS}</th>
								</tr>
							</thead>
							<tbody>
								{view.mandates.map((d) => {
									const mayRevoke = d.status === "active" && !view.auditor && (d.grantorUserId === view.userId || view.canManage);
									return (
										<tr key={d.id} className={ROW}>
											<td className={TD}>{personName(people, d.grantorUserId)}</td>
											<td className={`${TD} max-w-xs`}>{d.purpose}</td>
											<td className={TD}>
												{m.AGENT_MANDATE_LIMITS_TEXT(formatMinor(d.perPaymentMinor, d.currency), formatMinor(d.totalMinor, d.currency))}
												{d.approvalAboveMinor !== null && <div className={MUTED}>{m.AGENT_MANDATE_APPROVAL_ABOVE_TEXT(formatMinor(d.approvalAboveMinor, d.currency))}</div>}
											</td>
											<td className={TD}>{formatMinor(d.usedMinor, d.currency)}</td>
											<td className={`${TD} font-mono`}>{d.counterparties.join(", ")}</td>
											<td className={TD}>
												<div className="flex flex-col items-start gap-1">
													<Chip tone={STATUS_TONE[d.status] ?? "neutral"}>{m.AGENT_MANDATE_STATUS_LABELS[d.status] ?? d.status}</Chip>
													<span className={MUTED}>{d.status === "revoked" ? m.AGENT_MANDATE_REVOKED_ON(day(d.revokedAt)) : m.AGENT_MANDATE_EXPIRES_ON(day(d.expiresAt))}</span>
													{mayRevoke && (
														<DemoReadOnly>
															<Button
																size="sm"
																variant="outline"
																disabled={busy === d.id}
																onClick={() => act(d.id, `/api/agent-authorization/mandates/${d.id}`, { method: "DELETE" }, m.AGENT_MANDATE_REVOKED)}
															>
																{m.AGENT_MANDATE_REVOKE}
															</Button>
														</DemoReadOnly>
													)}
												</div>
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
				)}
			</div>

			{view.payments.some((p) => p.status !== "pending") && (
				<div className="flex flex-col gap-2">
					<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.AGENT_MANDATE_PAYMENTS_TITLE}</h3>
					<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
						<table className={TABLE}>
							<thead className={THEAD}>
								<tr>
									<th className={TH}>{m.AGENT_MANDATE_COL_ASKED}</th>
									<th className={TH}>{m.AGENT_MANDATE_COL_AMOUNT}</th>
									<th className={TH}>{m.AGENT_MANDATE_COL_COUNTERPARTY}</th>
									<th className={TH}>{m.AGENT_MANDATE_COL_STATUS}</th>
								</tr>
							</thead>
							<tbody>
								{view.payments
									.filter((p) => p.status !== "pending")
									.map((p) => (
										<tr key={p.id} className={ROW}>
											<td className={`${TD} whitespace-nowrap`}>{when(p.createdAt)}</td>
											<td className={TD}>{formatMinor(p.amountMinor, p.currency)}</td>
											<td className={TD}>
												<span className="font-mono">{p.counterparty}</span>
												{p.reference && <div className={MUTED}>{p.reference}</div>}
											</td>
											<td className={TD}>
												<Chip tone={STATUS_TONE[p.status] ?? "neutral"}>{m.AGENT_MANDATE_PAYMENT_STATUS_LABELS[p.status] ?? p.status}</Chip>
												{p.approverUserId && <div className={MUTED}>{m.AGENT_MANDATE_DECIDED_BY(personName(people, p.approverUserId))}</div>}
											</td>
										</tr>
									))}
							</tbody>
						</table>
					</div>
				</div>
			)}
		</div>
	);
}
