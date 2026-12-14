"use client";

import getMessage from "@/constants/messages";
import ServiceMap from "./service-map";

// SHIELD: problems — the Service map tab of the Telemetry hub: the map with
// node outlines from open problems and a details panel for the selected node.
export default function ServiceMapPage() {
	const m = getMessage();
	return (
		<section className="flex flex-col gap-3 p-4">
			<div>
				<h1 className="text-base font-semibold text-stone-900 dark:text-stone-100">{m.SERVICE_MAP_TAB}</h1>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.SERVICE_MAP_DESCRIPTION}</p>
			</div>
			<ServiceMap panel />
		</section>
	);
}
