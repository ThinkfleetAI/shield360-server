import { redirect } from "next/navigation";
import { BOT_CHECK_TABS, botCheckTabLink } from "@/lib/platform/bot-check/links";

// SHIELD: Shield360 Bot Check moved to Protect → Bot Check; old links land on its sites.
export default function BotCheckSettingsPage() {
	redirect(botCheckTabLink(BOT_CHECK_TABS.sites));
}
