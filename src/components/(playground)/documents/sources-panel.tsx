"use client";

// The connected document sources, with who may read them. Browsing shows
// names only, through the admin connection; no content is fetched.

import { useState } from "react";
import Link from "next/link";
import { LogIn, Plus, ShieldCheck, ShieldOff, UserCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import getMessage from "@/constants/messages";
import DocBrowser from "./doc-browser";
import { type DocumentsOverview, SOURCE_ICONS } from "./types";

export default function DocumentsSourcesPanel({
	data,
	loading,
	onGrant,
}: {
	data: DocumentsOverview;
	loading: boolean;
	onGrant: () => void;
}) {
	const m = getMessage();
	const [open, setOpen] = useState<string | null>(null);

	return (
		<div className="flex flex-col gap-3">
			<div className="flex justify-end">
				<Button asChild size="sm" className="h-8 gap-1">
					<Link href="/connectors">
						<Plus className="h-4 w-4" />
						{m.DOCUMENTS_ADD_SOURCE}
					</Link>
				</Button>
			</div>
			{!loading && data.sources.length === 0 && (
				<p className="rounded-md border border-dashed border-stone-300 p-4 text-sm text-stone-500 dark:border-stone-700">
					{m.DOCUMENTS_NO_SOURCES}{" "}
					<Link href="/connectors" className="underline underline-offset-2">
						{m.DOCUMENTS_ADD_SOURCE}
					</Link>
				</p>
			)}
			{data.sources.map((source) => {
				const grants = data.grants.filter((g) => g.resourceId === source.id);
				return (
					<Card key={source.id}>
						<CardContent className="flex flex-col gap-3 p-4">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex min-w-0 items-center gap-2">
									{SOURCE_ICONS[source.type] && (
										// eslint-disable-next-line @next/next/no-img-element
										<img src={SOURCE_ICONS[source.type]} alt="" className="h-5 w-5" />
									)}
									<span className="truncate font-medium">{source.name}</span>
									<Badge variant="outline">{source.typeLabel}</Badge>
									{source.redact ? (
										<Badge variant="outline" className="gap-1 border-emerald-300 text-emerald-700 dark:text-emerald-400">
											<ShieldCheck className="h-3 w-3" />
											{m.DOCUMENTS_REDACTING}
										</Badge>
									) : (
										<Badge variant="outline" className="gap-1 border-amber-300 text-amber-700">
											<ShieldOff className="h-3 w-3" />
											{m.DOCUMENTS_NOT_REDACTING}
										</Badge>
									)}
								</div>
								<div className="flex items-center gap-1">
									{source.type === "onenote" && (
										<Button asChild size="xs" variant={source.needsSignIn ? "default" : "ghost"} className="h-7 gap-1">
											{/* A navigation, not a fetch: Microsoft's sign-in page comes next. */}
											<a href={`/api/documents/${encodeURIComponent(source.id)}/oauth/start`}>
												<LogIn className="h-3.5 w-3.5" />
												{source.needsSignIn ? m.DOCUMENTS_SIGN_IN : m.DOCUMENTS_SIGN_IN_AGAIN}
											</a>
										</Button>
									)}
									<Button size="xs" variant="ghost" className="h-7" disabled={source.needsSignIn} onClick={() => setOpen(open === source.id ? null : source.id)}>
										{open === source.id ? m.DOCUMENTS_HIDE : m.DOCUMENTS_BROWSE}
									</Button>
									<Button size="xs" variant="outline" className="h-7" onClick={onGrant}>
										{m.DOCUMENTS_GRANT}
									</Button>
								</div>
							</div>
							{source.type === "onenote" && (
								<p className="flex items-center gap-1 text-xs text-stone-500">
									{source.signedInAs ? (
										<>
											<UserCheck className="h-3.5 w-3.5 text-emerald-600" />
											{m.DOCUMENTS_SIGNED_IN_AS(source.signedInAs)}
										</>
									) : (
										m.DOCUMENTS_NEEDS_SIGN_IN
									)}
								</p>
							)}
							<div className="text-xs text-stone-500">
								{grants.length === 0 ? (
									m.DOCUMENTS_NO_AGENTS_WITH_ACCESS
								) : (
									<span>
										{m.DOCUMENTS_AGENTS_WITH_ACCESS(grants.length)}:{" "}
										{grants.map((g, i) => (
											<span key={g.id}>
												{i > 0 && ", "}
												<span className="text-stone-700 dark:text-stone-300">{g.agentName}</span>
												{" "}({g.scopes.length === 0 ? m.DOCUMENTS_EVERYTHING.toLowerCase() : g.scopes.map((id) => g.scopeLabels[id] || id).join(", ")})
											</span>
										))}
									</span>
								)}
							</div>
							{open === source.id && <DocBrowser sourceId={source.id} pick="none" />}
						</CardContent>
					</Card>
				);
			})}
		</div>
	);
}
