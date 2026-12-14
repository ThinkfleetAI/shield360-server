"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import {
	SAAS_ADD_ONS,
	SAAS_ADD_ON_MAX_QUANTITY,
	SAAS_ADD_ON_ORDER,
	type BillingInterval,
	type SaasAllowances,
	// SHIELD: plans (SaaS module add-ons).
	SAAS_ANNUAL_MONTHS,
	SAAS_MODULE_ADD_ONS,
	SAAS_MODULE_ADD_ON_ORDER,
	SAAS_PILLAR_ADD_ON_ORDER,
	SAAS_MODULE_ADD_ON_QUANTITY,
	type SaasModuleAddOn,
	// SHIELD: security-first pricing.
	PLUGIN_ORDER,
	SECURITY_ADD_ON_ORDER,
	type SaasAddOn,
	type SaasAllowanceKey,
	type SaasCatalog,
} from "@/lib/base316/plans";
import {
	isModuleOffer,
	type AddOnOffer,
	type AddOnPreview,
	type ModuleAddOnOffer,
	type QuantityAddOnOffer,
} from "@/lib/base316/purchase";
import type { ModuleId } from "@/lib/modules/catalog";

/** SHIELD: security-first pricing — every allowance's sentence (the legacy ones and the covered types added 2026-11-20). */
export function allowanceText(m: ReturnType<typeof getMessage>): Record<SaasAllowanceKey, (n: number | null) => string> {
	return { ...m.BILLING_ALLOWANCE_TEXT, ...m.SECURITY_ALLOWANCE_TEXT };
}

/** SHIELD: security-first pricing — every add-on's unit word and every module add-on's text (legacy and security). */
const addOnUnit = (m: ReturnType<typeof getMessage>, addOn: SaasAddOn): string => ({ ...m.BILLING_ADD_ON_UNIT, ...m.BILLING_SECURITY_ADD_ON_UNIT })[addOn];
const moduleAddOnText = (m: ReturnType<typeof getMessage>, addOn: SaasModuleAddOn) => ({ ...m.BILLING_MODULE_ADD_ON_TEXT, ...m.BILLING_PLUGIN_TEXT })[addOn];

/**
 * SHIELD: plans (SaaS base + add-ons) — the add-ons on Settings → Billing.
 * They are Base316 addons on the organisation's one subscription: the cards
 * are what Base316 says the subscription carries and can buy
 * (api/billing/addons → GET /v1/me/subscription/addons, priced from its public
 * addon catalogue), so a Free organisation — whose plan no add-on lists —
 * sees none. A change is previewed first (the prorated charge now, or the
 * date a decrease takes effect), then confirmed. A decrease or removal waits
 * for the period end and shows as "reduces to N on <date>".
 *
 * SHIELD: plans (SaaS module add-ons) — above them, the modules: Cost,
 * Compliance, Security and the Governance bundle, each on or off (bought at
 * quantity 1, removed at the period end). They are listed on every plan, with
 * a module already held shown as included and, on Free, the hint that they
 * are sold on Team and Business. What is granted is the server's decision
 * (Base316's entitlements, plan-record.ts); this is presentation only.
 */

export function formatMoney(amount: string | number | null | undefined, currency: string): string {
	const value = Number(amount);
	if (amount === null || amount === undefined || amount === "" || !Number.isFinite(value)) return "";
	try {
		return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: value % 1 ? 2 : 0 }).format(value);
	} catch {
		return `${value} ${currency}`;
	}
}

const formatDate = (iso: string | null | undefined) => {
	if (!iso) return null;
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
};

type Failure = { err?: string; code?: string; paymentMethodUrl?: string; attachmentId?: string };

type ListState =
	| { status: "loading" }
	| { status: "error"; message: string }
	| { status: "ready"; addOns: AddOnOffer[]; currentPeriodEnd: string | null };

async function call<T>(input: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; failure: Failure }> {
	const m = getMessage();
	try {
		const res = await fetch(input, init);
		const body = (await res.json().catch(() => ({}))) as { data?: T } & Failure;
		if (res.ok && body.data !== undefined) return { ok: true, data: body.data };
		return { ok: false, failure: { ...body, err: body.err || m.BILLING_PURCHASE_UNAVAILABLE } };
	} catch {
		return { ok: false, failure: { err: m.BILLING_PURCHASE_UNAVAILABLE } };
	}
}

export default function AddOns({
	paid,
	included,
	interval = "monthly",
	modules = [],
	catalog = "legacy",
	pluginsOpen = false,
}: {
	paid: boolean;
	included: SaasAllowances;
	/** The plan's billing interval: what a module add-on is priced for before Base316 answers. */
	interval?: BillingInterval;
	/** The modules held now, so one already included is not offered. */
	modules?: ModuleId[];
	/** SHIELD: security-first pricing — the catalog of the plan held: its add-ons and plugins are the ones on sale. */
	catalog?: SaasCatalog;
	/** SHIELD: security-first pricing — plugins can be changed (any live security plan, Free included). */
	pluginsOpen?: boolean;
}) {
	const m = getMessage();
	const [list, setList] = useState<ListState>({ status: "loading" });

	const load = useCallback(async () => {
		const answer = await call<{ addOns: AddOnOffer[]; currentPeriodEnd: string | null }>("/api/billing/addons", { cache: "no-store" });
		setList(
			answer.ok
				? { status: "ready", addOns: answer.data.addOns ?? [], currentPeriodEnd: answer.data.currentPeriodEnd ?? null }
				: { status: "error", message: answer.failure.err || m.BILLING_ADD_ONS_UNAVAILABLE }
		);
	}, [m]);

	const security = catalog === "security";
	const modulesOpen = security ? pluginsOpen || paid : paid;
	useEffect(() => {
		if (paid || modulesOpen) void load();
	}, [paid, modulesOpen, load]);

	const order: readonly SaasAddOn[] = security ? [...SECURITY_ADD_ON_ORDER, ...SAAS_ADD_ON_ORDER] : SAAS_ADD_ON_ORDER;
	const ordered =
		list.status === "ready"
			? list.addOns
					.filter((offer): offer is QuantityAddOnOffer => !isModuleOffer(offer))
					.sort((a, b) => order.indexOf(a.addOn) - order.indexOf(b.addOn))
			: [];
	const moduleOffers = list.status === "ready" ? list.addOns.filter(isModuleOffer) : [];

	return (
		<>
			<ModuleAddOns
				paid={modulesOpen}
				security={security}
				list={list}
				offers={moduleOffers}
				interval={interval}
				modules={modules}
				onChanged={load}
			/>
			<QuantityAddOns paid={paid} security={security} list={list} ordered={ordered} included={included} onChanged={load} />
		</>
	);
}

function QuantityAddOns({
	paid,
	security,
	list,
	ordered,
	included,
	onChanged,
}: {
	paid: boolean;
	security: boolean;
	list: ListState;
	ordered: QuantityAddOnOffer[];
	included: SaasAllowances;
	onChanged: () => Promise<void>;
}) {
	const m = getMessage();
	return (
		<section id="billing-add-ons" aria-labelledby="billing-add-ons-title" className="flex flex-col gap-3" data-testid="billing-add-ons">
			<div>
				<h3 id="billing-add-ons-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
					{m.BILLING_ADD_ONS_TITLE}
				</h3>
				<p className="text-xs text-stone-500 dark:text-stone-400">{paid ? (security ? m.BILLING_SECURITY_ADD_ONS_DESCRIPTION : m.BILLING_ADD_ONS_DESCRIPTION) : m.BILLING_ADD_ONS_FREE_HINT}</p>
			</div>
			{!paid ? null : list.status === "loading" ? (
				<p className="text-sm text-stone-500 dark:text-stone-400" data-testid="billing-add-ons-loading">
					{m.BILLING_ADD_ONS_LOADING}
				</p>
			) : list.status === "error" ? (
				<p className="text-sm text-red-600 dark:text-red-400" role="alert" data-testid="billing-add-ons-error">
					{list.message}
				</p>
			) : ordered.length === 0 ? (
				<p className="text-sm text-stone-500 dark:text-stone-400" data-testid="billing-add-ons-empty">
					{m.BILLING_ADD_ONS_EMPTY}
				</p>
			) : (
				<ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
					{ordered.map((offer) => (
						<AddOnCard
							key={offer.key}
							offer={offer}
							included={included}
							currentPeriodEnd={list.currentPeriodEnd}
							onChanged={onChanged}
						/>
					))}
				</ul>
			)}
		</section>
	);
}

/** What the person is about to confirm. */
type Pending = { kind: "attach" | "quantity" | "remove"; quantity: number };

/**
 * One add-on's change: preview first, then confirm. Shared by the quantity
 * and the module cards; `done` says what happened, for the toast.
 */
function useAddOnChange(
	offer: AddOnOffer,
	onChanged: () => Promise<void>,
	done: (next: Pending, preview: AddOnPreview | undefined) => string
) {
	const [pending, setPending] = useState<Pending | null>(null);
	const [preview, setPreview] = useState<AddOnPreview | null>(null);
	const [busy, setBusy] = useState<"preview" | "confirm" | null>(null);
	const [failure, setFailure] = useState<Failure | null>(null);

	const reset = () => {
		setPending(null);
		setPreview(null);
		setFailure(null);
	};

	const review = async (next: Pending) => {
		setFailure(null);
		setPreview(null);
		setPending(next);
		setBusy("preview");
		const query = new URLSearchParams(
			offer.attachment ? { attachmentId: offer.attachment.id, quantity: String(next.quantity) } : { addonKey: offer.key, quantity: String(next.quantity) }
		);
		const answer = await call<{ preview: AddOnPreview }>(`/api/billing/addons/preview?${query}`, { cache: "no-store" });
		setBusy(null);
		if (answer.ok) setPreview(answer.data.preview);
		else {
			setPending(null);
			setFailure(answer.failure);
		}
	};

	const submit = async (next: Pending) => {
		setBusy("confirm");
		setFailure(null);
		const request =
			next.kind === "attach"
				? { method: "POST", body: { addonKey: offer.key, quantity: next.quantity } }
				: next.kind === "quantity"
					? { method: "PATCH", body: { attachmentId: offer.attachment?.id, quantity: next.quantity } }
					: { method: "DELETE", body: { attachmentId: offer.attachment?.id } };
		const answer = await call<{ preview: AddOnPreview }>("/api/billing/addons", {
			method: request.method,
			headers: { "content-type": "application/json" },
			body: JSON.stringify(request.body),
		});
		setBusy(null);
		if (!answer.ok) {
			setFailure(answer.failure);
			return;
		}
		toast.success(done(next, answer.data.preview));
		reset();
		await onChanged();
	};

	return { pending, preview, busy, failure, setFailure, reset, review, submit, working: busy !== null };
}

function AddOnCard({
	offer,
	included,
	currentPeriodEnd,
	onChanged,
}: {
	offer: QuantityAddOnOffer;
	included: SaasAllowances;
	currentPeriodEnd: string | null;
	onChanged: () => Promise<void>;
}) {
	const m = getMessage();
	const definition = SAAS_ADD_ONS[offer.addOn];
	const held = offer.attachment?.quantity ?? 0;
	const scheduled = offer.attachment?.scheduledQuantity ?? null;
	const [wanted, setWanted] = useState(Math.max(1, held));
	// The count after a change, once the list is read again.
	useEffect(() => setWanted(Math.max(1, held)), [held]);
	const { pending, preview, busy, failure, setFailure, reset, review, submit, working } = useAddOnChange(offer, onChanged, (next, done) =>
		next.kind === "attach"
			? m.BILLING_ADD_ON_DONE.attached
			: done?.direction === "increase"
				? m.BILLING_ADD_ON_DONE.increased
				: done?.direction === "unchanged"
					? m.BILLING_ADD_ON_DONE.withdrawn
					: m.BILLING_ADD_ON_DONE.scheduled(formatDate(done?.effectiveAt ?? currentPeriodEnd))
	);

	const annual = offer.interval === "annual";
	const base = included[definition.allowance];
	const allowance = base === null ? null : base + held * offer.unitAmount;
	const clamp = (n: number) => Math.min(SAAS_ADD_ON_MAX_QUANTITY, Math.max(1, Math.trunc(n) || 1));

	return (
		<li className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid={`billing-add-on-${offer.addOn}`}>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{offer.name}</p>
				<p className="text-xs text-stone-600 dark:text-stone-300">
					{m.BILLING_ADD_ON_UNIT_PRICE(formatMoney(offer.amount, offer.currency), addOnUnit(m, offer.addOn), annual)}
				</p>
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400">
				{held > 0 ? m.BILLING_ADD_ON_CURRENT(held) : m.BILLING_ADD_ON_NONE} ·{" "}
				{m.BILLING_ADD_ON_RESULT(allowanceText(m)[definition.allowance](allowance))}
			</p>
			{scheduled !== null ? (
				<div className="flex flex-wrap items-center gap-2" data-testid={`billing-add-on-${offer.addOn}-scheduled`}>
					<p className="text-xs text-amber-700 dark:text-amber-400">{m.BILLING_ADD_ON_SCHEDULED(scheduled, formatDate(currentPeriodEnd))}</p>
					<Button variant="outline" size="sm" disabled={working} onClick={() => submit({ kind: "quantity", quantity: held })}>
						{m.BILLING_ADD_ON_KEEP(held)}
					</Button>
				</div>
			) : null}
			{pending === null ? (
				<div className="flex flex-wrap items-center gap-2">
					<Button
						variant="outline"
						size="sm"
						aria-label={m.BILLING_ADD_ON_DECREASE(offer.name)}
						disabled={working || wanted <= 1}
						onClick={() => setWanted((n) => clamp(n - 1))}
					>
						−
					</Button>
					<Input
						className="h-8 w-20 text-center"
						type="number"
						min={1}
						max={SAAS_ADD_ON_MAX_QUANTITY}
						aria-label={m.BILLING_ADD_ON_QUANTITY_LABEL(offer.name)}
						value={wanted}
						disabled={working}
						onChange={(event) => setWanted(clamp(Number(event.target.value)))}
					/>
					<Button
						variant="outline"
						size="sm"
						aria-label={m.BILLING_ADD_ON_INCREASE(offer.name)}
						disabled={working || wanted >= SAAS_ADD_ON_MAX_QUANTITY}
						onClick={() => setWanted((n) => clamp(n + 1))}
					>
						+
					</Button>
					{offer.attachment ? (
						<>
							<Button size="sm" disabled={working || wanted === held} onClick={() => review({ kind: "quantity", quantity: wanted })}>
								{m.BILLING_ADD_ON_UPDATE}
							</Button>
							{scheduled !== 0 ? (
								<Button variant="ghost" size="sm" disabled={working} onClick={() => review({ kind: "remove", quantity: 0 })}>
									{m.BILLING_ADD_ON_REMOVE}
								</Button>
							) : null}
						</>
					) : (
						<Button size="sm" disabled={working} onClick={() => review({ kind: "attach", quantity: wanted })}>
							{m.BILLING_ADD_ON_ADD}
						</Button>
					)}
				</div>
			) : (
				<div className="flex flex-col gap-2 rounded-md bg-stone-50 p-2 dark:bg-stone-900" data-testid={`billing-add-on-${offer.addOn}-preview`}>
					{busy === "preview" || !preview ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.BILLING_ADD_ON_PREVIEWING}</p>
					) : (
						<PreviewText preview={preview} annual={annual} />
					)}
					<div className="flex flex-wrap gap-2">
						<Button
							size="sm"
							disabled={working || !preview || preview.direction === "unchanged"}
							onClick={() => submit(pending)}
						>
							{busy === "confirm" ? m.BILLING_PLAN_WORKING : m.BILLING_ADD_ON_CONFIRM}
						</Button>
						<Button variant="outline" size="sm" disabled={busy === "confirm"} onClick={reset}>
							{m.BILLING_ADD_ON_CANCEL}
						</Button>
					</div>
				</div>
			)}
			{failure ? (
				<div className="flex flex-col gap-1" role="alert" data-testid={`billing-add-on-${offer.addOn}-error`}>
					<p className="text-xs text-red-600 dark:text-red-400">{failure.err}</p>
					{failure.code === "no_payment_method" && failure.paymentMethodUrl ? (
						<a className="text-xs font-medium text-primary underline" href={failure.paymentMethodUrl}>
							{m.BILLING_ADD_ON_ADD_CARD}
						</a>
					) : null}
					{failure.code === "already_attached" ? (
						<Button
							variant="link"
							size="sm"
							className="h-auto self-start p-0 text-xs"
							onClick={() => {
								setFailure(null);
								void onChanged();
							}}
						>
							{m.BILLING_ADD_ON_CHANGE_INSTEAD}
						</Button>
					) : null}
				</div>
			) : null}
		</li>
	);
}

// ------------------------------------------------------- module add-ons
//
// SHIELD: plans (SaaS module add-ons).

function ModuleAddOns({
	paid,
	security,
	list,
	offers,
	interval,
	modules,
	onChanged,
}: {
	paid: boolean;
	security: boolean;
	list: ListState;
	offers: ModuleAddOnOffer[];
	interval: BillingInterval;
	modules: ModuleId[];
	onChanged: () => Promise<void>;
}) {
	const m = getMessage();
	const ready = !paid || list.status === "ready";
	return (
		<section
			id="billing-module-add-ons"
			aria-labelledby="billing-module-add-ons-title"
			className="flex flex-col gap-3"
			data-testid="billing-module-add-ons"
		>
			<div>
				<h3 id="billing-module-add-ons-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
					{security ? m.BILLING_PLUGINS_TITLE : m.BILLING_MODULE_ADD_ONS_TITLE}
				</h3>
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{security ? m.BILLING_PLUGINS_DESCRIPTION : m.BILLING_MODULE_ADD_ONS_DESCRIPTION}
					{paid ? null : ` ${security ? m.BILLING_PLUGINS_NEEDS_PLAN : m.BILLING_MODULE_ADD_ONS_FREE_HINT}`}
				</p>
			</div>
			{paid && list.status === "loading" ? (
				<p className="text-sm text-stone-500 dark:text-stone-400" data-testid="billing-module-add-ons-loading">
					{m.BILLING_ADD_ONS_LOADING}
				</p>
			) : paid && list.status === "error" ? (
				<p className="text-sm text-red-600 dark:text-red-400" role="alert" data-testid="billing-module-add-ons-error">
					{list.message}
				</p>
			) : ready ? (
				<ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
					{/* SHIELD: four-pillar billing — the add-ons on sale, and a legacy one only while it is held. */}
					{/* SHIELD: security-first pricing — on a security plan the plugins are on sale instead. */}
					{SAAS_MODULE_ADD_ON_ORDER.filter(
						(addOn) => (security ? PLUGIN_ORDER : SAAS_PILLAR_ADD_ON_ORDER).includes(addOn) || offers.some((offer) => offer.addOn === addOn && offer.attachment)
					).map((addOn) => (
						<ModuleAddOnCard
							key={addOn}
							addOn={addOn}
							offer={offers.find((offer) => offer.addOn === addOn) ?? null}
							paid={paid}
							interval={interval}
							held={modules}
							currentPeriodEnd={list.status === "ready" ? list.currentPeriodEnd : null}
							onChanged={onChanged}
						/>
					))}
				</ul>
			) : null}
		</section>
	);
}

/** A placeholder offer for a module add-on Base316 does not list: priced from plans.ts, never bought. */
const listedOffer = (addOn: SaasModuleAddOn, interval: BillingInterval): ModuleAddOnOffer => ({
	kind: "module",
	addOn,
	key: "",
	name: SAAS_MODULE_ADD_ONS[addOn].name,
	amount: String(SAAS_MODULE_ADD_ONS[addOn].monthly * (interval === "annual" ? SAAS_ANNUAL_MONTHS : 1)),
	currency: "USD",
	interval,
	modules: [...SAAS_MODULE_ADD_ONS[addOn].modules],
	attachment: null,
	available: false,
});

function ModuleAddOnCard({
	addOn,
	offer,
	paid,
	interval,
	held,
	currentPeriodEnd,
	onChanged,
}: {
	addOn: SaasModuleAddOn;
	offer: ModuleAddOnOffer | null;
	paid: boolean;
	interval: BillingInterval;
	held: ModuleId[];
	currentPeriodEnd: string | null;
	onChanged: () => Promise<void>;
}) {
	const m = getMessage();
	const shown = offer ?? listedOffer(addOn, interval);
	const text = moduleAddOnText(m, addOn);
	const attached = shown.attachment;
	const ending = attached?.scheduledQuantity === 0;
	// Held without this add-on (a grandfathered tier, Enterprise): nothing to buy.
	const included = !attached && shown.modules.length > 0 && shown.modules.every((id) => held.includes(id));
	const { pending, preview, busy, failure, setFailure, reset, review, submit, working } = useAddOnChange(shown, onChanged, (next, done) =>
		next.kind === "attach"
			? m.BILLING_MODULE_ADD_ON_DONE.attached
			: done?.direction === "unchanged" || next.kind === "quantity"
				? m.BILLING_MODULE_ADD_ON_DONE.withdrawn
				: m.BILLING_MODULE_ADD_ON_DONE.scheduled(formatDate(done?.effectiveAt ?? currentPeriodEnd))
	);
	const annual = shown.interval === "annual";
	const status = attached ? m.BILLING_MODULE_ADD_ON_ON : included ? m.BILLING_MODULE_ADD_ON_INCLUDED : m.BILLING_MODULE_ADD_ON_OFF;
	const testId = `billing-module-add-on-${addOn}`;

	return (
		<li
			className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800"
			data-testid={testId}
			data-state={attached ? (ending ? "ending" : "on") : included ? "included" : "off"}
		>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{text.name}</p>
				<p className="text-xs text-stone-600 dark:text-stone-300">
					{m.BILLING_MODULE_ADD_ON_PRICE(formatMoney(shown.amount, shown.currency), annual)}
				</p>
			</div>
			<p className="text-xs text-stone-600 dark:text-stone-300">{text.description}</p>
			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.BILLING_MODULE_ADD_ON_UNLOCKS(...shown.modules.map((id) => m.BILLING_MODULE_NAMES[id]))} · {status}
			</p>
			{attached && ending ? (
				<div className="flex flex-wrap items-center gap-2" data-testid={`${testId}-ending`}>
					<p className="text-xs text-amber-700 dark:text-amber-400">{m.BILLING_MODULE_ADD_ON_ENDING(formatDate(currentPeriodEnd))}</p>
					<Button
						variant="outline"
						size="sm"
						disabled={working}
						onClick={() => submit({ kind: "quantity", quantity: Math.max(SAAS_MODULE_ADD_ON_QUANTITY, attached.quantity) })}
					>
						{m.BILLING_MODULE_ADD_ON_KEEP}
					</Button>
				</div>
			) : null}
			{!paid || included || (attached && ending) ? null : pending === null ? (
				<div className="flex flex-wrap items-center gap-2">
					{attached ? (
						<Button variant="outline" size="sm" disabled={working} onClick={() => review({ kind: "remove", quantity: 0 })}>
							{m.BILLING_MODULE_ADD_ON_TURN_OFF}
						</Button>
					) : offer ? (
						<Button size="sm" disabled={working} onClick={() => review({ kind: "attach", quantity: SAAS_MODULE_ADD_ON_QUANTITY })}>
							{m.BILLING_MODULE_ADD_ON_TURN_ON}
						</Button>
					) : (
						<Button size="sm" variant="outline" disabled>
							{m.BILLING_MODULE_ADD_ON_NOT_ON_SALE}
						</Button>
					)}
				</div>
			) : (
				<div className="flex flex-col gap-2 rounded-md bg-stone-50 p-2 dark:bg-stone-900" data-testid={`${testId}-preview`}>
					{busy === "preview" || !preview ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.BILLING_ADD_ON_PREVIEWING}</p>
					) : (
						<PreviewText preview={preview} annual={annual} />
					)}
					<div className="flex flex-wrap gap-2">
						<Button size="sm" disabled={working || !preview || preview.direction === "unchanged"} onClick={() => submit(pending)}>
							{busy === "confirm" ? m.BILLING_PLAN_WORKING : m.BILLING_ADD_ON_CONFIRM}
						</Button>
						<Button variant="outline" size="sm" disabled={busy === "confirm"} onClick={reset}>
							{m.BILLING_ADD_ON_CANCEL}
						</Button>
					</div>
				</div>
			)}
			{failure ? (
				<div className="flex flex-col gap-1" role="alert" data-testid={`${testId}-error`}>
					<p className="text-xs text-red-600 dark:text-red-400">{failure.err}</p>
					{failure.code === "no_payment_method" && failure.paymentMethodUrl ? (
						<a className="text-xs font-medium text-primary underline" href={failure.paymentMethodUrl}>
							{m.BILLING_ADD_ON_ADD_CARD}
						</a>
					) : null}
					{failure.code === "already_attached" ? (
						<Button
							variant="link"
							size="sm"
							className="h-auto self-start p-0 text-xs"
							onClick={() => {
								setFailure(null);
								void onChanged();
							}}
						>
							{m.BILLING_ADD_ONS_RELOAD}
						</Button>
					) : null}
				</div>
			) : null}
		</li>
	);
}

function PreviewText({ preview, annual }: { preview: AddOnPreview; annual: boolean }) {
	const m = getMessage();
	if (preview.direction === "unchanged") {
		return <p className="text-xs text-stone-600 dark:text-stone-300">{m.BILLING_ADD_ON_PREVIEW_UNCHANGED}</p>;
	}
	const now = Number(preview.total) > 0;
	return (
		<div className="flex flex-col gap-0.5 text-xs text-stone-700 dark:text-stone-300">
			<p>{now ? m.BILLING_ADD_ON_PREVIEW_NOW(formatMoney(preview.total, preview.currency)) : m.BILLING_ADD_ON_PREVIEW_NOTHING_NOW}</p>
			{preview.effective === "period_end" ? <p>{m.BILLING_ADD_ON_PREVIEW_LATER(formatDate(preview.effectiveAt ?? preview.currentPeriodEnd))}</p> : null}
			{preview.quantity > 0 ? <p>{m.BILLING_ADD_ON_PREVIEW_RECURRING(formatMoney(preview.newRecurringAmount, preview.currency), annual)}</p> : null}
		</div>
	);
}
