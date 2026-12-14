import { createHash } from "crypto";
import { appBaseUrl } from "@/lib/alerts/channels/format";
import { TEAMS_COLOR_ICON_PNG_BASE64, TEAMS_OUTLINE_ICON_PNG_BASE64 } from "./icons";
import type { TeamsBot } from "./bot";
import { zipStore } from "./zip";

// The Teams app package an organisation uploads to Teams: a manifest naming
// this deployment's bot, and two icons. The bot may only be added to teams
// (never a personal or group chat), and it asks for no permissions beyond
// receiving the messages that mention it.

const MANIFEST_SCHEMA = "https://developer.microsoft.com/en-us/json-schemas/teams/v1.17/MicrosoftTeams.schema.json";

/** A stable app id per bot, so uploading a new package updates the app rather than adding another. */
function appIdFor(botAppId: string): string {
	const hex = createHash("sha256").update(`shield360-teams-app:${botAppId}`).digest("hex");
	// A version 4-shaped UUID, as the manifest expects.
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function teamsManifest(bot: TeamsBot, env: Record<string, string | undefined> = process.env) {
	const base = appBaseUrl(env) || "https://app.shield360.ai";
	const host = new URL(base).hostname;
	return {
		$schema: MANIFEST_SCHEMA,
		manifestVersion: "1.17",
		version: "1.0.0",
		id: appIdFor(bot.appId),
		developer: {
			name: "Shield360",
			websiteUrl: base,
			privacyUrl: "https://shield360.ai/privacy",
			termsOfUseUrl: "https://shield360.ai/terms",
		},
		name: { short: "Shield360", full: "Shield360 Alerts" },
		description: {
			short: "Shield360 alerts in your Teams channels.",
			full: "Posts Shield360 alerts about AI spend, the guard, the fleet and the agent gateway to the Teams channels you choose. Link a team with the code Shield360 gives you under Alerts → Channels.",
		},
		icons: { color: "color.png", outline: "outline.png" },
		accentColor: "#1C1917",
		bots: [
			{
				botId: bot.appId,
				scopes: ["team"],
				isNotificationOnly: false,
				supportsFiles: false,
				commandLists: [{ scopes: ["team"], commands: [{ title: "link", description: "Link this team to Shield360 with the code from Alerts → Channels." }] }],
			},
		],
		permissions: ["identity"],
		validDomains: [host],
	};
}

/** The package as a zip, ready to upload to Teams. */
export function teamsAppPackage(bot: TeamsBot, env: Record<string, string | undefined> = process.env): Buffer {
	return zipStore([
		{ name: "manifest.json", data: Buffer.from(JSON.stringify(teamsManifest(bot, env), null, 2)) },
		{ name: "color.png", data: Buffer.from(TEAMS_COLOR_ICON_PNG_BASE64, "base64") },
		{ name: "outline.png", data: Buffer.from(TEAMS_OUTLINE_ICON_PNG_BASE64, "base64") },
	]);
}
