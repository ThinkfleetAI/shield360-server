// SHIELD: navigation v4 — the headings of the one list. Pure, so the rules are
// tested without the providers.
import type { RoleView } from "@/lib/modules/role-views";
import type { SidebarSection } from "@/types/sidebar";

/** Where a person's folded headings are kept in this browser; nothing until they are known. */
export const navCollapsedKey = (userId?: string | null) => (userId ? `shield360:nav-collapsed:${userId}` : null);

/**
 * Whether a heading starts folded for someone who has not chosen. A heading
 * opens on the page it holds, and a narrowed role's menu is short enough to
 * show whole: Spend is the Finance role's reason to be here.
 */
export function startsFolded(section: SidebarSection, context: { roleView?: RoleView | null; holdsOpenPage: boolean }): boolean {
	return Boolean(section.defaultCollapsed) && !context.roleView && !context.holdsOpenPage;
}
