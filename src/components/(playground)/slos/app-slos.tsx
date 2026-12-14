"use client";

// SHIELD: service level objectives — one app's SLOs, as a small section of
// the app's page (Application security → an app).

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { Empty, Failed, Loading, useAlertsData } from "@/components/(playground)/alerts/parts";
import type { SloListView } from "@/lib/slo/shared";
import SloFormDialog from "./slo-form";
import { SloTable } from "./slos-page";
import { SloDetailSheet } from "@/components/(playground)/workspaces/drawers/engineering-records";

export default function AppSlos({ app }: { app: string }) {
	const m = getMessage();
	const [load, reload] = useAlertsData<SloListView>(`/api/telemetry/slos?service=${encodeURIComponent(app)}`);
	const [adding, setAdding] = useState(false);
	// SHIELD: workspace detail drawers — a row opens the SLO's read-only panel here (its page is Engineering's).
	const [opened, setOpened] = useState<{ id: string; name: string } | null>(null);
	const items = load.state === "ready" ? load.data.items : [];
	const open = (id: string, name?: string) => setOpened({ id, name: name || items.find((s) => s.id === id)?.name || "" });
	const canManage = load.state === "ready" && load.data.canManage;
	return (
		<Panel
			title={m.SLO_APP_SECTION}
			// SHIELD: workspace isolation — the SLO pages are Engineering's; the app's SLOs show here, each opening its panel.
			actions={null}
		>
			{load.state === "loading" ? <Loading /> : null}
			{/* Without telemetry access the section says nothing rather than refusing on an app page. */}
			{load.state === "forbidden" ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.SLO_APP_FORBIDDEN}</p> : null}
			{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
			{load.state === "ready" ? (
				load.data.items.length ? (
					<SloTable items={load.data.items} onOpen={open} compact />
				) : (
					<Empty
						action={
							canManage ? (
								<Button size="sm" variant="outline" onClick={() => setAdding(true)}>
									{m.SLO_NEW}
								</Button>
							) : undefined
						}
					>
						{m.SLO_APP_EMPTY}
					</Empty>
				)
			) : null}
			{adding ? <SloFormDialog initial={null} service={app} onClose={() => setAdding(false)} onSaved={(slo) => open(slo.id, slo.name)} /> : null}
			{opened ? <SloDetailSheet id={opened.id} label={opened.name} open onOpenChange={(next) => (next ? null : setOpened(null))} /> : null}
		</Panel>
	);
}
