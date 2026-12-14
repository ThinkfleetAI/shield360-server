import Link from "next/link";
import { ArrowUpRight, CheckCircle2, FileLock2, FileText, Mail, ShieldCheck } from "lucide-react";
import { Badge, BadgeWithDot } from "@/components/base/badges/badges";
import getMessage from "@/constants/messages";
import type { TrustCenterData } from "@/lib/trust/public";
import type { TrustControl } from "@/lib/trust/controls";
import { dayLabel, relativeTime } from "@/lib/trust/format";
import AccessRequestForm from "./access-request-form";

// SHIELD: trust center — the public page. Server-rendered from
// readTrustCenter() (lib/trust/public.ts); every string is a message. Only the
// request form runs in the browser.

const SECTION = "scroll-mt-24 border-t border-border-secondary py-10 sm:py-14";
const H2 = "text-xl font-semibold text-text-primary sm:text-2xl";
const LEAD = "mt-2 max-w-3xl text-sm text-tertiary sm:text-md";
const ITEM = "rounded-xl border border-border-secondary bg-bg-primary p-4 shadow-xs";

const COMPLIANCE_COLOR = { achieved: "success", audit_in_progress: "brand", readiness: "blue", planned: "gray", not_started: "gray" } as const;
const CONTROL_COLOR = { passing: "success", attention: "warning", not_applicable: "gray" } as const;

function groupControls(controls: TrustControl[]) {
	const groups = new Map<string, TrustControl[]>();
	for (const control of controls) {
		const key = `${control.framework}\u0000${control.category}`;
		groups.set(key, [...(groups.get(key) ?? []), control]);
	}
	return Array.from(groups.entries()).map(([key, rows]) => {
		const [framework, category] = key.split("\u0000") as [string, string];
		return { key, framework, category, rows };
	});
}

export default function TrustPage({ data, now = Date.now() }: { data: TrustCenterData; now?: number }) {
	const m = getMessage();
	const { controls } = data;
	const anyAchieved = data.compliance.some((c) => c.status === "achieved");
	const requestable = data.policies.filter((p) => p.visibility === "request").map((p) => ({ slug: p.slug, title: m.TRUST_POLICY_TITLES[p.slug] ?? p.slug }));
	const allComingSoon = data.policies.every((p) => p.visibility === "coming_soon");
	const total = controls.controls.length;

	return (
		<div className="min-h-screen bg-bg-secondary text-text-primary">
			<header className="sticky top-0 z-10 border-b border-border-secondary bg-bg-primary/95 backdrop-blur">
				<div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
					<Link href="/trust" className="flex items-center gap-2 font-semibold text-text-primary">
						<ShieldCheck className="h-5 w-5 text-fg-brand-primary" aria-hidden />
						<span>{m.TRUST_BRAND}</span>
						<span className="font-normal text-tertiary">{m.TRUST_HERO_EYEBROW}</span>
					</Link>
					<nav aria-label={m.TRUST_NAV_LABEL} className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-tertiary">
						{(Object.keys(m.TRUST_NAV) as (keyof typeof m.TRUST_NAV)[]).map((id) => (
							<a key={id} href={`#${id}`} className="hover:text-text-primary focus-visible:text-text-primary">
								{m.TRUST_NAV[id]}
							</a>
						))}
					</nav>
				</div>
			</header>

			<main className="mx-auto max-w-5xl px-4">
				<section id="overview" className="scroll-mt-24 py-10 sm:py-16">
					<p className="text-sm font-semibold text-brand-secondary">{m.TRUST_HERO_EYEBROW}</p>
					<h1 className="mt-2 text-display-xs font-semibold text-text-primary sm:text-display-sm">{m.TRUST_HERO_TITLE}</h1>
					<p className={LEAD}>{m.TRUST_HERO_BODY}</p>
					{!anyAchieved && <p className="mt-4 max-w-3xl rounded-lg border border-border-secondary bg-bg-primary p-3 text-sm text-text-secondary">{m.TRUST_NO_CERTIFICATION_NOTE}</p>}

					<h2 className="mt-10 text-lg font-semibold text-text-primary">{m.TRUST_COMMITMENTS_TITLE}</h2>
					<ul className="mt-4 grid gap-3 sm:grid-cols-2">
						{m.TRUST_COMMITMENTS.map((c) => (
							<li key={c.title} className={ITEM}>
								<p className="flex items-center gap-2 font-medium text-text-primary">
									<CheckCircle2 className="h-4 w-4 shrink-0 text-fg-success-primary" aria-hidden />
									{c.title}
								</p>
								<p className="mt-1 text-sm text-tertiary">{c.body}</p>
							</li>
						))}
					</ul>

					<div className={`${ITEM} mt-6`}>
						<h2 className="font-semibold text-text-primary">{m.TRUST_CONTACT_TITLE}</h2>
						<p className="mt-1 text-sm text-tertiary">{m.TRUST_CONTACT_BODY}</p>
						<div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium">
							<a className="inline-flex items-center gap-1.5 text-brand-secondary hover:underline" href={`mailto:${m.TRUST_SECURITY_EMAIL}?subject=${encodeURIComponent(m.TRUST_SECURITY_SUBJECT)}`}>
								<Mail className="h-4 w-4" aria-hidden />
								{m.TRUST_SECURITY_EMAIL}
							</a>
						</div>
					</div>
				</section>

				<section id="compliance" className={SECTION}>
					<h2 className={H2}>{m.TRUST_COMPLIANCE_TITLE}</h2>
					<p className={LEAD}>{m.TRUST_COMPLIANCE_DESCRIPTION}</p>
					<ul className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
						{data.compliance.map((item) => (
							<li key={item.key} className={ITEM}>
								<div className="flex flex-wrap items-start justify-between gap-2">
									<p className="font-semibold text-text-primary">{m.TRUST_COMPLIANCE_NAMES[item.key]}</p>
									<BadgeWithDot type="pill-color" size="sm" color={COMPLIANCE_COLOR[item.status]}>
										{m.TRUST_COMPLIANCE_STATUS_LABELS[item.status]}
									</BadgeWithDot>
								</div>
								<p className="mt-2 text-sm text-tertiary">{m.TRUST_COMPLIANCE_DESCRIPTIONS[item.key]}</p>
								{item.note && <p className="mt-2 text-sm text-text-secondary">{item.note}</p>}
							</li>
						))}
					</ul>
				</section>

				<section id="controls" className={SECTION}>
					<div className="flex flex-wrap items-end justify-between gap-3">
						<div>
							<h2 className={H2}>{m.TRUST_CONTROLS_TITLE}</h2>
							<p className={LEAD}>{m.TRUST_CONTROLS_DESCRIPTION}</p>
						</div>
						{controls.available && controls.updatedAt && (
							<div className="text-sm text-tertiary sm:text-right">
								<p className="font-medium text-text-primary">{m.TRUST_CONTROLS_SUMMARY(controls.summary.passing, total - controls.summary.notApplicable)}</p>
								<p>{m.TRUST_CONTROLS_UPDATED(relativeTime(controls.updatedAt, now))}</p>
								{controls.asOf && <p>{m.TRUST_CONTROLS_AS_OF(dayLabel(controls.asOf))}</p>}
							</div>
						)}
					</div>
					{!controls.available ? (
						<p className={`${ITEM} mt-6 text-sm text-tertiary`}>{m.TRUST_CONTROLS_EMPTY}</p>
					) : (
						<div className="mt-6 space-y-6">
							{groupControls(controls.controls).map((group) => (
								<div key={group.key}>
									<h3 className="text-sm font-semibold text-text-primary">
										{group.framework === "iso_42001"
											? `${group.category} ${m.TRUST_CONTROL_CATEGORIES[group.category] ?? ""}`.trim()
											: m.TRUST_FRAMEWORK_LABELS[group.framework] ?? group.framework}
									</h3>
									<ul className="mt-2 divide-y divide-border-secondary overflow-hidden rounded-xl border border-border-secondary bg-bg-primary">
										{group.rows.map((control) => (
											<li key={`${control.framework}-${control.controlId}`} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
												<div className="min-w-0">
													<p className="text-sm font-medium text-text-primary">
														<span className="mr-2 font-mono text-xs text-tertiary">{control.controlId}</span>
														{control.title}
													</p>
													<p className="text-xs text-tertiary">
														{m.TRUST_CONTROL_LAST_CHECKED}: {dayLabel(control.lastChecked)}
													</p>
												</div>
												<BadgeWithDot type="pill-color" size="sm" color={CONTROL_COLOR[control.status]}>
													{m.TRUST_CONTROL_STATUS_LABELS[control.status]}
												</BadgeWithDot>
											</li>
										))}
									</ul>
								</div>
							))}
						</div>
					)}
					<p className="mt-4 text-xs text-tertiary">{m.TRUST_CONTROLS_DISCLAIMER}</p>
				</section>

				<section id="resources" className={SECTION}>
					<h2 className={H2}>{m.TRUST_RESOURCES_TITLE}</h2>
					<p className={LEAD}>{m.TRUST_RESOURCES_DESCRIPTION}</p>
					{allComingSoon && <p className="mt-4 text-sm text-text-secondary">{m.TRUST_RESOURCES_COMING_SOON_NOTE}</p>}
					<ul className="mt-6 grid gap-2 sm:grid-cols-2">
						{data.policies.map((policy) => {
							const title = m.TRUST_POLICY_TITLES[policy.slug] ?? policy.slug;
							const Icon = policy.visibility === "request" ? FileLock2 : FileText;
							return (
								<li key={policy.slug} className="flex items-center justify-between gap-3 rounded-lg border border-border-secondary bg-bg-primary px-4 py-3">
									<span className="flex min-w-0 items-center gap-2 text-sm text-text-primary">
										<Icon className="h-4 w-4 shrink-0 text-fg-quaternary" aria-hidden />
										<span className="truncate">{title}</span>
									</span>
									{policy.visibility === "public" ? (
										<Link href={`/trust/policies/${policy.slug}`} className="shrink-0 text-sm font-medium text-brand-secondary hover:underline">
											{m.TRUST_POLICY_VISIBILITY_LABELS.public}
										</Link>
									) : (
										<Badge type="pill-color" size="sm" color={policy.visibility === "request" ? "blue" : "gray"}>
											{m.TRUST_POLICY_VISIBILITY_LABELS[policy.visibility]}
										</Badge>
									)}
								</li>
							);
						})}
					</ul>
					<div className={`${ITEM} mt-6`}>
						<h3 className="font-semibold text-text-primary">{m.TRUST_REQUEST_TITLE}</h3>
						<p className="mt-1 text-sm text-tertiary">{m.TRUST_REQUEST_DESCRIPTION}</p>
						<AccessRequestForm policies={requestable} siteKey={data.botCheckSiteKey} />
					</div>
				</section>

				<section id="subprocessors" className={SECTION}>
					<h2 className={H2}>{m.TRUST_SUBPROCESSORS_TITLE}</h2>
					<p className={LEAD}>{m.TRUST_SUBPROCESSORS_DESCRIPTION}</p>
					<ul className="mt-6 grid gap-3">
						{data.subprocessors.map(({ id, website }) => {
							const s = m.TRUST_SUBPROCESSORS[id];
							if (!s) return null;
							return (
								<li key={id} className={ITEM}>
									<a href={website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-text-primary hover:underline">
										{s.name}
										<ArrowUpRight className="h-4 w-4 text-fg-quaternary" aria-hidden />
									</a>
									<dl className="mt-2 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
										<div>
											<dt className="text-xs font-medium text-tertiary">{m.TRUST_SUBPROCESSOR_COLUMNS.purpose}</dt>
											<dd className="text-text-secondary">{s.purpose}</dd>
										</div>
										<div>
											<dt className="text-xs font-medium text-tertiary">{m.TRUST_SUBPROCESSOR_COLUMNS.data}</dt>
											<dd className="text-text-secondary">{s.data}</dd>
										</div>
										<div>
											<dt className="text-xs font-medium text-tertiary">{m.TRUST_SUBPROCESSOR_COLUMNS.location}</dt>
											<dd className="text-text-secondary">{s.location}</dd>
										</div>
									</dl>
								</li>
							);
						})}
					</ul>
					<p className="mt-4 text-sm text-tertiary">{m.TRUST_SUBPROCESSORS_NOTE}</p>
				</section>

				<section id="faq" className={SECTION}>
					<h2 className={H2}>{m.TRUST_FAQ_TITLE}</h2>
					<div className="mt-6 divide-y divide-border-secondary overflow-hidden rounded-xl border border-border-secondary bg-bg-primary">
						{m.TRUST_FAQ.map((item) => (
							<details key={item.q} className="group px-4 py-3">
								<summary className="cursor-pointer list-none text-sm font-medium text-text-primary marker:hidden">{item.q}</summary>
								<p className="mt-2 text-sm text-tertiary">{item.a}</p>
							</details>
						))}
					</div>
				</section>
			</main>
		</div>
	);
}
