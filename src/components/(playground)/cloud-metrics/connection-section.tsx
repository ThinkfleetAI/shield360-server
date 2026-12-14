"use client";

// SHIELD: cloud metrics — one connection on the Cloud page: a status strip
// (cloud, account and regions, health, last and next pull, what it read),
// its menu (edit, pull now, pause or resume, disconnect with a confirm), the
// problems its last pull reported with their fixes, and then its data: the
// service tabs and charts. Each state says what happens next: finish setup,
// paused, waiting for the first pull, a service with nothing to read.

import { useState } from "react";
import { MoreVertical, Pause, Pencil, Play, RefreshCw, Trash2 } from "lucide-react";
import { alertsApi } from "@/components/(playground)/alerts/parts";
import ConfirmDialog from "@/components/(playground)/query-dashboards/confirm-dialog";
import type { DashboardSummary } from "@/components/(playground)/query-dashboards/api";
import { Button } from "@/components/base/buttons/button";
import { Dropdown } from "@/components/base/dropdown/dropdown";
import getMessage from "@/constants/messages";
import type { ConnectionView } from "@/lib/platform/cloud-metrics/crud";
import {
	awsAccountOf,
	fixesOf,
	healthOf,
	lastPullOf,
	minutesBetween,
	needsRole,
	nextPullAt,
	placesOf,
	syncMinutesOf,
	type Fix,
} from "@/lib/platform/cloud-metrics/status";
import type { RequestQueue } from "@/lib/query-dashboards/loading";
import type { RangeId } from "@/lib/query-dashboards/time";
import { formatDateTime } from "@/utils/date";
import type { Step } from "./connection-dialog";
import { API, CloudMark, FixCard, HealthBadge, compact } from "./parts";
import ServicePanels, { type SavedDashboards } from "./service-panels";

type Notice = { ok: boolean; text: string } | null;

function Callout({ title, body, children, testId }: { title: string; body: string; children?: React.ReactNode; testId: string }) {
	return (
		<div className="flex flex-col items-start gap-3 rounded-xl bg-bg-secondary p-5 sm:flex-row sm:items-center sm:justify-between" data-testid={testId}>
			<div className="flex max-w-2xl flex-col gap-1">
				<p className="text-sm font-semibold text-text-primary">{title}</p>
				<p className="text-sm text-tertiary">{body}</p>
			</div>
			{children ? <div className="flex shrink-0 flex-wrap gap-2">{children}</div> : null}
		</div>
	);
}

export default function ConnectionSection({
	connection,
	canManage,
	awsPrincipalArn,
	range,
	refreshKey,
	queue,
	dashboards,
	onDashboardSaved,
	onEdit,
	onChanged,
	onRemoved,
	now = Date.now(),
}: {
	connection: ConnectionView;
	canManage: boolean;
	awsPrincipalArn: string | null;
	range: RangeId;
	refreshKey: number;
	queue: RequestQueue;
	dashboards: SavedDashboards;
	onDashboardSaved: (d: DashboardSummary) => void;
	onEdit: (step?: Step) => void;
	onChanged: (c: ConnectionView) => void;
	onRemoved: () => void;
	now?: number;
}) {
	const m = getMessage();
	const c = connection;
	const url = `${API}/${encodeURIComponent(c.id)}`;
	const [busy, setBusy] = useState<string | null>(null);
	const [notice, setNotice] = useState<Notice>(null);
	const [confirmRemove, setConfirmRemove] = useState(false);
	const [pulled, setPulled] = useState(0);
	const health = healthOf(c);
	const pull = lastPullOf(c);
	const next = nextPullAt(c);
	// S3 request metrics are an opt-in choice (and billed per bucket), not a
	// fault: the S3 tab's empty state says how, so no banner over every tab.
	const fixes = fixesOf(c, { principalArn: awsPrincipalArn }).filter((f) => f.kind !== "aws_s3_request_metrics");
	const places = placesOf(c);
	const account = c.cloud === "aws" ? awsAccountOf(c.settings.roleArn) : "";

	const act = async (key: string, work: () => Promise<void>) => {
		setBusy(key);
		setNotice(null);
		try {
			await work();
		} catch (err) {
			setNotice({ ok: false, text: err instanceof Error ? err.message : m.CLOUD_METRICS_REQUEST_FAILED });
		} finally {
			setBusy(null);
		}
	};
	const setEnabled = (enabled: boolean) => act("toggle", async () => onChanged(await alertsApi<ConnectionView>(url, { method: "PATCH", body: JSON.stringify({ enabled }) })));
	const pullNow = () =>
		act("pull", async () => {
			const r = await alertsApi<{ outcome: { ok: boolean; message: string }; connection: ConnectionView }>(`${url}/pull`, { method: "POST", body: "{}" });
			onChanged(r.connection);
			setPulled((n) => n + 1);
			setNotice({ ok: r.outcome.ok, text: r.outcome.ok ? m.CLOUD_METRICS_PULLED(r.outcome.message) : r.outcome.message });
		});
	const remove = () =>
		act("remove", async () => {
			await alertsApi(url, { method: "DELETE" });
			setConfirmRemove(false);
			onRemoved();
		});

	const onMenu = (key: string) => {
		if (key === "edit") onEdit();
		else if (key === "pull") void pullNow();
		else if (key === "pause") void setEnabled(false);
		else if (key === "resume") void setEnabled(true);
		else if (key === "disconnect") setConfirmRemove(true);
	};

	const fixAction = (fix: Fix) =>
		canManage && (fix.kind === "aws_assume_role" || fix.kind === "azure_credentials" || fix.kind === "gcp_credentials") ? (
			<Button size="xs" color="secondary" onPress={() => onEdit("access")}>
				{m.CLOUD_METRICS_FIX_EDIT}
			</Button>
		) : undefined;

	// S3 and EKS read only what the customer turned on: the tab says how (the fix above has the commands).
	const emptyNote = (service: string) => {
		const how = m.CLOUD_METRICS_OPT_IN_HOW[`${c.cloud}.${service}`];
		return how ? <p className="mx-auto max-w-2xl text-sm text-text-secondary">{how}</p> : null;
	};

	const meta = [
		m.CLOUD_METRICS_CLOUD_NAMES[c.cloud],
		account ? m.CLOUD_METRICS_ACCOUNT(account) : null,
		places.length ? places.join(", ") : null,
		m.CLOUD_METRICS_SYNC_EVERY(syncMinutesOf(c)).toLowerCase(),
	].filter((x): x is string => !!x);

	const pullLine = pull?.at ? (
		<span title={formatDateTime(pull.at)}>
			{m.CLOUD_METRICS_LAST_PULL_AGO(-minutesBetween(now, Date.parse(pull.at)))}
			{pull.ok && pull.points !== null ? ` · ${m.CLOUD_METRICS_PULL_SIZE(compact(pull.points), pull.resources ?? 0)}` : ""}
			{next ? ` · ${m.CLOUD_METRICS_NEXT_PULL(minutesBetween(now, next))}` : ""}
		</span>
	) : null;

	const showData = health === "error" || health === "warning" || health === "healthy" || (health === "paused" && !!pull);

	return (
		<section className="flex flex-col rounded-xl bg-bg-primary shadow-xs ring-1 ring-border-secondary" data-testid="cloud-connection" aria-label={c.name}>
			<header className="flex flex-wrap items-start justify-between gap-3 border-b border-border-secondary px-5 py-4">
				<div className="flex min-w-0 items-start gap-3">
					<CloudMark cloud={c.cloud} />
					<div className="flex min-w-0 flex-col gap-1">
						<div className="flex flex-wrap items-center gap-2">
							<h2 className="truncate text-md font-semibold text-text-primary">{c.name}</h2>
							<HealthBadge health={health} />
						</div>
						<p className="text-xs text-tertiary">{meta.join(" · ")}</p>
						{pullLine ? <p className="text-xs text-tertiary">{pullLine}</p> : null}
					</div>
				</div>
				{canManage ? (
					<div className="flex items-center gap-2">
						<Button size="sm" color="secondary" iconLeading={Pencil} onPress={() => onEdit()}>
							{m.CLOUD_METRICS_EDIT}
						</Button>
						<Dropdown.Root>
							<Button size="sm" color="tertiary" iconLeading={MoreVertical} aria-label={m.CLOUD_METRICS_MENU(c.name)} isDisabled={!!busy} />
							<Dropdown.Popover className="w-56">
								<Dropdown.Menu aria-label={m.CLOUD_METRICS_MENU(c.name)} onAction={(key) => onMenu(String(key))}>
									<Dropdown.Section>
										<Dropdown.Item id="edit" icon={Pencil} label={m.CLOUD_METRICS_EDIT} />
										<Dropdown.Item id="pull" icon={RefreshCw} label={m.CLOUD_METRICS_PULL_NOW} isDisabled={!c.enabled} />
										{c.enabled ? (
											<Dropdown.Item id="pause" icon={Pause} label={m.CLOUD_METRICS_PAUSE} />
										) : (
											<Dropdown.Item id="resume" icon={Play} label={m.CLOUD_METRICS_RESUME} isDisabled={needsRole(c)} />
										)}
									</Dropdown.Section>
									<Dropdown.Separator />
									<Dropdown.Section>
										<Dropdown.Item id="disconnect" icon={Trash2} label={m.CLOUD_METRICS_DISCONNECT} />
									</Dropdown.Section>
								</Dropdown.Menu>
							</Dropdown.Popover>
						</Dropdown.Root>
					</div>
				) : null}
			</header>

			<div className="flex flex-col gap-4 p-5">
				{notice ? (
					<p role="status" className={`text-sm ${notice.ok ? "text-success-primary" : "text-error-primary"}`}>
						{notice.text}
					</p>
				) : null}
				{busy === "pull" ? <p className="text-sm text-tertiary">{m.CLOUD_METRICS_PULLING}</p> : null}

				{health === "setup" ? (
					<Callout testId="cloud-state-setup" title={m.CLOUD_METRICS_SETUP_TITLE} body={canManage ? m.CLOUD_METRICS_SETUP_BODY : m.CLOUD_METRICS_SETUP_BODY_READ_ONLY}>
						{canManage ? (
							<Button size="sm" color="primary" onPress={() => onEdit("access")}>
								{m.CLOUD_METRICS_FINISH_SETUP}
							</Button>
						) : null}
					</Callout>
				) : null}

				{health === "paused" && !pull ? (
					<Callout testId="cloud-state-paused" title={m.CLOUD_METRICS_PAUSED_TITLE} body={m.CLOUD_METRICS_PAUSED_NEVER_BODY}>
						{canManage ? (
							<Button size="sm" color="primary" iconLeading={Play} isLoading={busy === "toggle"} onPress={() => void setEnabled(true)}>
								{m.CLOUD_METRICS_START}
							</Button>
						) : null}
					</Callout>
				) : null}

				{health === "paused" && pull ? (
					<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-bg-secondary px-4 py-3" data-testid="cloud-state-paused">
						<p className="text-sm text-text-secondary">{m.CLOUD_METRICS_PAUSED_BODY}</p>
						{canManage ? (
							<Button size="sm" color="secondary" iconLeading={Play} isLoading={busy === "toggle"} onPress={() => void setEnabled(true)}>
								{m.CLOUD_METRICS_RESUME}
							</Button>
						) : null}
					</div>
				) : null}

				{health === "waiting" ? (
					<Callout testId="cloud-state-waiting" title={m.CLOUD_METRICS_WAITING_TITLE} body={m.CLOUD_METRICS_WAITING_BODY(syncMinutesOf(c))}>
						{canManage ? (
							<Button size="sm" color="primary" iconLeading={RefreshCw} isLoading={busy === "pull"} isDisabled={!!busy} onPress={() => void pullNow()}>
								{m.CLOUD_METRICS_PULL_NOW}
							</Button>
						) : null}
					</Callout>
				) : null}

				{fixes.length ? (
					<div className="flex flex-col gap-2">
						{fixes.map((fix) => (
							<FixCard key={`${fix.kind}-${fix.action || fix.detail}`} fix={fix} action={fixAction(fix)} />
						))}
					</div>
				) : null}

				{showData ? (
					<ServicePanels
						connection={c}
						range={range}
						refreshKey={refreshKey + pulled}
						queue={queue}
						dashboards={dashboards}
						onDashboardSaved={onDashboardSaved}
						emptyNote={emptyNote}
					/>
				) : null}
			</div>

			{confirmRemove ? (
				<ConfirmDialog
					title={m.CLOUD_METRICS_DISCONNECT_TITLE(c.name)}
					body={m.CLOUD_METRICS_DISCONNECT_CONFIRM}
					confirmLabel={m.CLOUD_METRICS_DISCONNECT}
					cancelLabel={m.CLOUD_METRICS_CANCEL}
					destructive
					onConfirm={() => void remove()}
					onCancel={() => setConfirmRemove(false)}
				/>
			) : null}
		</section>
	);
}
