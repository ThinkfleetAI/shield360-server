import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — SIEM exports: the demo sends its events nowhere.
export default function SettingsIntegrationsLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="siem">{children}</DemoGate>;
}
