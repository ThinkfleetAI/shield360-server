"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Cable, ChevronDown, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { headerScopeTriggerClassName } from "../header-scope-pill";
import getMessage from "@/constants/messages";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { changeActiveDatabaseConfig } from "@/helpers/client/database-config";
import {
  DEFAULT_ENVIRONMENT,
  environmentStorageKey as storageKeyFor,
  selectDatabaseConfigForEnvironment,
} from "@/lib/tenancy/active-environment";

type Environment = { name: string };

export default function DatabaseConfigSwitch({
  className,
  contentAlign = "start",
  contentSide = "right",
}: {
  className?: string;
  contentAlign?: "center" | "end" | "start";
  contentSide?: "bottom" | "left" | "right" | "top";
}) {
  const messages = getMessage();
  const router = useRouter();
  const project = useRootStore(getCurrentProject);
  const currentEnvironment = useRootStore(getCurrentProjectEnvironment);
  const databaseConfigList = useRootStore(getDatabaseConfigList);
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [persistedEnvironment, setPersistedEnvironment] = useState<string>();
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  const environmentStorageKey = project?.id ? storageKeyFor(project.id) : "";
  const selectedEnvironment = currentEnvironment || persistedEnvironment || DEFAULT_ENVIRONMENT;
  // SHIELD: every request uses the selected environment's config; name it here.
  const configsLoaded = Array.isArray(databaseConfigList);
  const activeConfig = selectDatabaseConfigForEnvironment(databaseConfigList, selectedEnvironment);

  useEffect(() => {
    if (!environmentStorageKey) return;
    const stored = window.localStorage.getItem(environmentStorageKey);
    const environment = stored || DEFAULT_ENVIRONMENT;
    setPersistedEnvironment(environment);
    useRootStore.getState().project.setCurrentEnvironment(environment);
  }, [environmentStorageKey]);

  // SHIELD: keep the stored per-user flag on the selected environment's config,
  // so a request that sends no environment header uses the same database.
  useEffect(() => {
    if (!project?.id || !activeConfig?.id || activeConfig.isCurrent) return;
    // The list can still be the previous project's while a switch settles.
    if ((activeConfig as { projectId?: string | null }).projectId !== project.id) return;
    void changeActiveDatabaseConfig(activeConfig.id, () => undefined, { silent: true });
  }, [project?.id, activeConfig?.id, activeConfig?.isCurrent]);

  const loadEnvironments = async () => {
    const response = await fetch("/api/project/environment");
    if (!response.ok) return;
    const body = await response.json();
    setEnvironments(
      Array.from(
        new Set<string>([
          "production",
          ...(body.environments || []).map((item: Environment) => item.name),
        ])
      )
        .sort()
        .map((environment) => ({ name: environment }))
    );
  };

  useEffect(() => {
    void loadEnvironments();
  }, [project?.id]);

  const selectEnvironment = async (environment: string) => {
    if (environmentStorageKey) {
      window.localStorage.setItem(environmentStorageKey, environment);
      setPersistedEnvironment(environment);
    }
    useRootStore.getState().project.setCurrentEnvironment(environment);
		window.dispatchEvent(new CustomEvent("shield360:environment-changed", { detail: { environment } }));
		router.refresh();
	};

  const createEnvironment = async () => {
    if (!name.trim()) return;
    setSaving(true);
    try {
      const response = await fetch("/api/project/environment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!response.ok) return;
      const body = await response.json();
      await loadEnvironments();
      await selectEnvironment(body.environment.name);
      setName("");
      setCreateOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className={cn("flex items-center gap-1", className)}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={headerScopeTriggerClassName}>
              <span className="min-w-0 truncate">{selectedEnvironment}</span>
              {configsLoaded ? (
                <span
                  className={cn(
                    "min-w-0 max-w-28 truncate text-[11px] font-normal",
                    activeConfig ? "text-stone-500 dark:text-stone-400" : "text-amber-700 dark:text-amber-400"
                  )}
                  title={activeConfig ? messages.ENVIRONMENT_ACTIVE_DATABASE(activeConfig.name) : messages.ENVIRONMENT_NO_DATABASE}
                >
                  {activeConfig ? activeConfig.name : messages.ENVIRONMENT_NO_DATABASE}
                </span>
              ) : null}
              <ChevronDown className="size-3 shrink-0 opacity-50" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-64" side={contentSide} align={contentAlign}>
            <DropdownMenuLabel>{messages.ENVIRONMENT_SWITCH_LABEL}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {environments.map((environment) => {
              const config = selectDatabaseConfigForEnvironment(databaseConfigList, environment.name);
              return (
                <DropdownMenuItem
                  key={environment.name}
                  onSelect={() => void selectEnvironment(environment.name)}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="font-medium">{environment.name}</span>
                  {configsLoaded ? (
                    <span className="min-w-0 truncate text-xs text-stone-500 dark:text-stone-400">
                      {config ? config.name : messages.ENVIRONMENT_NO_DATABASE}
                    </span>
                  ) : null}
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuItem asChild>
              <Link href={project?.id ? `/organisation/project/${project.id}/environments` : "/organisation"}>
                <Cable className="mr-2 size-3.5" />{messages.PROJECT_ENVIRONMENTS}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setCreateOpen(true)}>
              <Plus className="mr-2 size-3.5" />
              Create environment
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create environment</DialogTitle>
            <DialogDescription>
              Environments group the ClickHouse database and telemetry connectors used by this project.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="global-new-environment">Environment name</Label>
            <Input
              id="global-new-environment"
              value={name}
              onChange={(event) => setName(event.target.value.toLowerCase())}
              placeholder="staging"
            />
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => void createEnvironment()} disabled={saving || !name.trim()}>
              {saving ? "Creating…" : "Create environment"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
