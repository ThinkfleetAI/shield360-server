"use client";

import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";
import Catalog from "./catalog";
import Lineage from "./lineage";

// SHIELD: Govern → Data lineage. The lineage of the current environment's
// data and the organisation's classification catalog. "Show in lineage" on a
// catalog row opens the lineage filtered to that classification.

export default function DataLineage() {
	const m = getMessage();
	const [tab, setTab] = useState("lineage");
	const [focus, setFocus] = useState<{ key: string; nonce: number } | undefined>(undefined);
	return (
		<Tabs value={tab} onValueChange={setTab}>
			<TabsList>
				<TabsTrigger value="lineage">{m.DATA_LINEAGE_TAB_LINEAGE}</TabsTrigger>
				<TabsTrigger value="catalog">{m.DATA_LINEAGE_TAB_CATALOG}</TabsTrigger>
			</TabsList>
			<TabsContent value="lineage" className="pt-3">
				<Lineage focusClassification={focus} />
			</TabsContent>
			<TabsContent value="catalog" className="pt-3">
				<Catalog
					onShowLineage={(key) => {
						setFocus({ key, nonce: Date.now() });
						setTab("lineage");
					}}
				/>
			</TabsContent>
		</Tabs>
	);
}
