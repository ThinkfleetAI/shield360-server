import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — the vault: the demo organisation stores no secrets.
export default function VaultLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="vault">{children}</DemoGate>;
}
