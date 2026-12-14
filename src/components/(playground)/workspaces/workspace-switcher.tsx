"use client";

import { useRouter } from "next/navigation";
import { Check, ChevronsUpDown, Lock } from "lucide-react";
import getMessage from "@/constants/messages";
import { WORKSPACE_ICONS } from "@/constants/workspace-menus";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { WORKSPACES, showsSwitcher } from "@/lib/workspaces/catalog";
import { cn } from "@/lib/utils";
import { useWorkspace } from "./workspace-context";

// SHIELD: workspaces — the switcher at the top of the sidebar. People with one
// workspace see its name and nothing to switch; everyone else picks a
// workspace. A locked workspace opens its home, which shows the upgrade
// prompt. There is no separate "command center" entry: /command is
// Engineering's home (lib/workspaces/catalog.ts), reached by picking
// Engineering, which also switches the workspace.

export function WorkspaceSwitcher({ compact }: { compact: boolean }) {
	const m = getMessage();
	const router = useRouter();
	const { enabled, current, available, select } = useWorkspace();
	if (!enabled) return null;
	// SHIELD: workspaces — given none yet (a role whose workspaces come from groups, in no group).
	if (!current) return <p className={cn("mb-2 px-1.5 text-xs text-stone-500", compact && "sr-only")}>{m.WORKSPACE_NONE_GIVEN}</p>;

	const CurrentIcon = WORKSPACE_ICONS[current];
	const label = (
		<>
			<span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900">
				<CurrentIcon className="size-3.5" />
			</span>
			<span className={cn("min-w-0 flex-1 truncate text-left text-[13px] font-semibold text-stone-900 dark:text-stone-100", compact && "sr-only")}>
				{m.WORKSPACE_NAMES[current]}
			</span>
		</>
	);

	if (!showsSwitcher(available)) {
		return <div className={cn("mb-2 flex h-9 items-center gap-2 px-1.5", compact && "justify-center")}>{label}</div>;
	}

	return (
		<div className="mb-2">
			<DropdownMenu>
				<DropdownMenuTrigger
					aria-label={m.WORKSPACE_SWITCHER_LABEL}
					className={cn(
						"flex h-9 w-full items-center gap-2 rounded-md px-1.5 hover:bg-stone-200/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:hover:bg-stone-800/60 dark:focus-visible:ring-stone-300",
						compact && "justify-center"
					)}
				>
					{label}
					{compact ? null : <ChevronsUpDown className="size-3.5 shrink-0 text-stone-500" />}
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="w-72">
					<DropdownMenuLabel className="text-xs font-medium text-stone-500">{m.WORKSPACE_SWITCHER_HEADING}</DropdownMenuLabel>
					{available.map(({ id, open }) => {
						const Icon = WORKSPACE_ICONS[id];
						return (
							<DropdownMenuItem
								key={id}
								className="gap-2.5 py-2"
								onSelect={() => {
									select(id);
									router.push(WORKSPACES[id].home);
								}}
							>
								<Icon className="size-4 shrink-0" />
								<span className="flex min-w-0 flex-1 flex-col">
									<span className="text-[13px] font-medium">{m.WORKSPACE_NAMES[id]}</span>
									<span className="text-xs text-stone-500">{open ? m.WORKSPACE_HINTS[id] : m.WORKSPACE_LOCKED}</span>
								</span>
								{!open ? <Lock className="size-3.5 shrink-0 text-stone-400" aria-label={m.WORKSPACE_LOCKED} /> : id === current ? <Check className="size-4 shrink-0" /> : null}
							</DropdownMenuItem>
						);
					})}
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
}
