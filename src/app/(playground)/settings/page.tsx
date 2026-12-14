"use client";
import { useEffect } from "react";
import { usePostHog } from "posthog-js/react";
import { SettingsIcon } from "lucide-react";
import { CLIENT_EVENTS } from "@/constants/events";
import { useRouter } from "next/navigation";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { SettingsMenu } from "@/components/(playground)/settings-nav";
import { useNavV2 } from "@/components/(playground)/sidebar/nav-version";
import { useNavItems } from "@/components/(playground)/sidebar/use-nav-items";
import getMessage from "@/constants/messages";
import type { SidebarSection } from "@/types/sidebar";

// SHIELD: navigation v2 — Settings is one sidebar link, and this page lists
// every settings page by group. With the flag off it still opens Profile.

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

export default function DefaultSettingsPage() {
  const posthog = usePostHog();
  const router = useRouter();
  const navV2 = useNavV2();
  const items = useNavItems();
  const m = getMessage();
  const section = items.find(
    (item): item is SidebarSection => item.type === "section" && Boolean(item.page)
  );

  useEffect(() => {
    posthog?.capture(CLIENT_EVENTS.SETTINGS_PAGE_VISITED);
    if (!navV2) router.replace("/settings/profile");
  }, [navV2]);

  if (!navV2 || !section) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <FeaturePageHeader
        eyebrow={m.SIDEBAR_SETTINGS}
        title={m.SETTINGS_HOME_TITLE}
        description={m.SETTINGS_HOME_DESCRIPTION}
        icon={<SettingsIcon className="h-4 w-4" />}
        tone={HEADER_TONE}
      />
      <div className="w-full max-w-5xl px-4 py-6">
        <SettingsMenu section={section} className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3" />
      </div>
    </div>
  );
}
