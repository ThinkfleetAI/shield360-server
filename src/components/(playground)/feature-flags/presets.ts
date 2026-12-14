/**
 * SHIELD: feature flags — AI presets for a new flag. A starting point the
 * person edits before saving, nothing more: the server validates what is sent
 * like any other flag.
 *
 *   model   a string flag whose variations are provider/model ids; the SDKs'
 *           flags.model(key, context, default) reads it
 *   prompt  a JSON flag whose variations name Prompt Hub prompt versions
 *           ({ "name", "version" }); flags.prompt(key, context, default) fetches the one served
 *   kill    a boolean flag that serves true while the feature may run; switching
 *           it off serves false, the safe default. flags.killSwitch(key, context)
 *           is true when it is engaged
 */

import getMessage from "@/constants/messages";
import type { Draft } from "./flag-editor";

export const FLAG_PRESETS = ["blank", "model", "prompt", "kill"] as const;
export type FlagPreset = (typeof FLAG_PRESETS)[number];

export function presetDraft(preset: Exclude<FlagPreset, "blank">, key: string, name: string): Draft {
	const m = getMessage();
	const base = { key, name, appName: "", rules: [] };
	if (preset === "model") {
		return {
			...base,
			description: m.FLAGS_PRESET_MODEL_DESCRIPTION,
			type: "string",
			variations: [
				{ key: "primary", name: m.FLAGS_PRESET_MODEL_PRIMARY, value: "openai/gpt-4o" },
				{ key: "fallback", name: m.FLAGS_PRESET_MODEL_FALLBACK, value: "openai/gpt-4o-mini" },
			],
			offVariation: "fallback",
			fallthrough: { variation: "primary" },
		};
	}
	if (preset === "prompt") {
		return {
			...base,
			description: m.FLAGS_PRESET_PROMPT_DESCRIPTION,
			type: "json",
			variations: [
				{ key: "current", name: m.FLAGS_PRESET_PROMPT_CURRENT, value: JSON.stringify({ name: "my-prompt", version: "1.0.0" }, null, 2) },
				{ key: "candidate", name: m.FLAGS_PRESET_PROMPT_CANDIDATE, value: JSON.stringify({ name: "my-prompt", version: "1.1.0" }, null, 2) },
			],
			offVariation: "current",
			fallthrough: { variation: "current" },
		};
	}
	return {
		...base,
		description: m.FLAGS_PRESET_KILL_DESCRIPTION,
		type: "boolean",
		variations: [
			{ key: "on", name: m.FLAGS_PRESET_KILL_LIVE, value: "true" },
			{ key: "off", name: m.FLAGS_PRESET_KILL_KILLED, value: "false" },
		],
		offVariation: "off",
		fallthrough: { variation: "on" },
	};
}
