import type { SelfMonitoringScript as Settings } from "@/lib/self-monitoring/config";

// SHIELD: self-monitoring — the console's own Web SDK tag (lib/self-monitoring/config.ts).
// Rendered on the server, only when an operator configured a browser key.
export default function SelfMonitoringScript({ settings }: { settings: Settings | null }) {
	if (!settings) return null;
	return (
		<script
			src={settings.src}
			async
			data-key={settings.key}
			data-endpoint={settings.endpoint}
			data-service={settings.service}
			data-environment={settings.environment}
			data-version={settings.version}
			data-sample-rate={settings.sampleRate}
		/>
	);
}
