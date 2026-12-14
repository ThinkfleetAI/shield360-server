// SHIELD: model testing — the badge tone of each schedule state.
import type { ScheduleState } from "@/lib/platform/governance/model-testing/types";

export const STATE_TONE: Record<ScheduleState, "good" | "warn" | "bad" | "neutral"> = { current: "good", due_soon: "warn", overdue: "bad", never: "bad" };
