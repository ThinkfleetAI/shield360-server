"use client";

// SHIELD: cloud metrics — pieces the Cloud page and its connection dialog
// share: the service, region and interval pickers, the estimate, the status
// badge, and a problem's fix (what is missing, the exact policy or command).

import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { BadgeWithDot } from "@/components/base/badges/badges";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import CodeBlock from "@/components/common/code-block";
import getMessage from "@/constants/messages";
import { AWS_REGIONS, LIMITS, SERVICES, SYNC_MINUTES, type Cloud, type Estimate } from "@/lib/platform/cloud-metrics/catalog";
import { serviceLabelOf } from "@/lib/platform/cloud-metrics/dashboards";
import type { Fix, Health } from "@/lib/platform/cloud-metrics/status";

export const API = "/api/telemetry/cloud";
export const LABEL = "text-xs font-medium text-text-secondary";
export const HINT = "text-xs text-tertiary";
export const SELECT =
	"h-9 rounded-lg bg-bg-primary px-2 text-sm text-text-primary shadow-xs ring-1 ring-border-primary ring-inset outline-focus-ring focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-60";

export const compact = (n: number) => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);
const megabytes = (bytes: number) => `${(bytes / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;

export function ServicePicker({ cloud, value, onChange, disabled }: { cloud: Cloud; value: string[]; onChange: (next: string[]) => void; disabled?: boolean }) {
	const m = getMessage();
	return (
		<fieldset className="flex flex-col gap-2">
			<legend className={`mb-2 ${LABEL}`}>{m.CLOUD_METRICS_SERVICES}</legend>
			<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
				{SERVICES[cloud].map((s) => (
					<div key={s.id} className="rounded-lg p-3 ring-1 ring-border-secondary">
						<Checkbox
							isDisabled={disabled}
							isSelected={value.includes(s.id)}
							onChange={(on) => onChange(on ? [...value, s.id] : value.filter((x) => x !== s.id))}
							label={serviceLabelOf(cloud, s.id)}
							hint={s.optIn ? m.CLOUD_METRICS_SERVICE_OPT_IN[`${cloud}.${s.id}`] || m.CLOUD_METRICS_METRIC_COUNT(s.metrics.length) : m.CLOUD_METRICS_METRIC_COUNT(s.metrics.length)}
						/>
					</div>
				))}
			</div>
		</fieldset>
	);
}

export function SyncPicker({ value, onChange, disabled }: { value: string; onChange: (next: string) => void; disabled?: boolean }) {
	const m = getMessage();
	return (
		<label className={`flex flex-col gap-1.5 ${LABEL}`}>
			{m.CLOUD_METRICS_SYNC}
			<select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={`${SELECT} w-56`}>
				{SYNC_MINUTES.map((n) => (
					<option key={n} value={String(n)}>
						{m.CLOUD_METRICS_SYNC_EVERY(n)}
					</option>
				))}
			</select>
			<span className={HINT}>{m.CLOUD_METRICS_SYNC_HINT}</span>
		</label>
	);
}

export function RegionPicker({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
	const m = getMessage();
	return (
		<fieldset className="flex flex-col gap-2">
			<legend className={`mb-2 ${LABEL}`}>{m.CLOUD_METRICS_REGIONS(LIMITS.regions)}</legend>
			<div className="grid max-h-44 grid-cols-2 gap-1.5 overflow-y-auto rounded-lg p-2 ring-1 ring-border-secondary sm:grid-cols-3">
				{AWS_REGIONS.map((r) => (
					<Checkbox
						key={r}
						isSelected={value.includes(r)}
						isDisabled={!value.includes(r) && value.length >= LIMITS.regions}
						onChange={(on) => onChange(on ? [...value, r] : value.filter((x) => x !== r))}
						label={r}
					/>
				))}
			</div>
		</fieldset>
	);
}

export function EstimateView({ cloud, estimate, errors }: { cloud: Cloud; estimate: Estimate; errors: string[] }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-1 rounded-lg bg-bg-secondary p-3 text-xs text-text-secondary" data-testid="cloud-estimate">
			<p className="font-medium text-text-primary">{m.CLOUD_METRICS_ESTIMATE_SUMMARY(estimate.resources, compact(estimate.pointsPerMonth), megabytes(estimate.bytesPerMonth))}</p>
			<ul className="list-disc pl-5">
				{estimate.services.map((s) => (
					<li key={s.id}>{m.CLOUD_METRICS_ESTIMATE_SERVICE(serviceLabelOf(cloud, s.id), s.resources, compact(s.pointsPerMonth))}</li>
				))}
			</ul>
			<p>{m.CLOUD_METRICS_ESTIMATE_API(compact(estimate.apiReadsPerMonth), m.CLOUD_METRICS_CLOUD_NAMES[cloud])}</p>
			{estimate.capped ? <p className="text-warning-primary">{m.CLOUD_METRICS_ESTIMATE_CAPPED(LIMITS.resourcesPerService)}</p> : null}
			{errors.map((e) => (
				<p key={e} className="text-warning-primary">
					{e}
				</p>
			))}
			<p className="text-tertiary">{m.CLOUD_METRICS_ESTIMATE_NOTE}</p>
		</div>
	);
}

const HEALTH_COLOR: Record<Health, "success" | "warning" | "error" | "gray" | "brand"> = {
	healthy: "success",
	warning: "warning",
	error: "error",
	paused: "gray",
	setup: "brand",
	waiting: "brand",
};

export function HealthBadge({ health }: { health: Health }) {
	const m = getMessage();
	return (
		<BadgeWithDot size="sm" type="pill-color" color={HEALTH_COLOR[health]}>
			{m.CLOUD_METRICS_HEALTH[health]}
		</BadgeWithDot>
	);
}

/** A cloud's mark: its short name in a tile, the same in both themes. */
export function CloudMark({ cloud }: { cloud: Cloud }) {
	const m = getMessage();
	return (
		<span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-bg-secondary text-[11px] font-bold tracking-tight text-text-secondary ring-1 ring-border-secondary">
			{m.CLOUD_METRICS_CLOUD_SHORT[cloud]}
		</span>
	);
}

/** One problem the last pull (or a test) reported: what it means, where, and the fix to copy. */
export function FixCard({ fix, action }: { fix: Fix; action?: ReactNode }) {
	const m = getMessage();
	const tone = fix.kind === "aws_container_insights" || fix.kind === "aws_s3_request_metrics" || fix.kind === "throttled" ? "warning" : "error";
	return (
		<div
			role={tone === "error" ? "alert" : "status"}
			data-testid="cloud-fix"
			className={`flex flex-col gap-2 rounded-lg p-3 ring-1 ring-inset ${tone === "error" ? "bg-error-primary ring-error_subtle" : "bg-warning-primary ring-border-secondary"}`}
		>
			<div className="flex items-start gap-2">
				<AlertTriangle aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${tone === "error" ? "text-fg-error-secondary" : "text-fg-warning-secondary"}`} />
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<p className="text-sm font-semibold text-text-primary">{m.CLOUD_METRICS_FIX_TITLE(fix.kind, fix.action)}</p>
					<p className="text-xs text-text-secondary">{m.CLOUD_METRICS_FIX_BODY(fix.kind, fix.action)}</p>
					{fix.where.length ? <p className="text-xs text-tertiary">{m.CLOUD_METRICS_FIX_WHERE(fix.where.join(", "))}</p> : null}
					{fix.detail ? <p className="text-xs break-words text-tertiary">{m.CLOUD_METRICS_FIX_DETAIL(fix.detail)}</p> : null}
				</div>
				{action}
			</div>
			{fix.code ? <CodeBlock className="text-xs" language={fix.code.language} code={fix.code.text} /> : null}
		</div>
	);
}
