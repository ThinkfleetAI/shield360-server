"use client";

import { useCallback } from "react";
import { usePathname } from "next/navigation";
import { hrefInWorkspace, workspaceOfRoute, type WorkspaceHref } from "@/lib/workspaces/routes";

// SHIELD: workspace isolation — the gate a shared component puts every link to
// another workspace's page through. On a page one workspace owns, a link to a
// page another owns becomes that workspace's own copy (Security's logs and
// traces) or nothing, and the component shows no link. The guard test accepts
// a cross-workspace route only on a line that uses `inWorkspace` (or
// `ownPage`), so name the result that:
//
//   const inWorkspace = useWorkspaceHref();
//   const href = inWorkspace(`/telemetry/traces/${id}`);
//   return href ? <Link href={href}>…</Link> : <span>…</span>;

export function useWorkspaceHref(): WorkspaceHref {
	const pathname = usePathname();
	return useCallback((href: string) => hrefInWorkspace(workspaceOfRoute(pathname || "/"), href), [pathname]);
}

/**
 * The stricter gate for a full-screen page: the href only when this workspace
 * owns it (or nobody does), never another workspace's copy — in Security the
 * side panel is the trace's detail, and its explorer is already open.
 */
export function useOwnPage(): WorkspaceHref {
	const inWorkspace = useWorkspaceHref();
	return useCallback((href: string) => (inWorkspace(href) === href ? href : null), [inWorkspace]);
}
