"use client";
import { lens } from "@dhmk/zustand-lens";
import { UserStore } from "@/types/store/user";
import { effectiveTimeZone } from "@/lib/timezone";
import { setDisplayTimeZone } from "@/utils/date";

export const userStoreSlice: UserStore = lens((setStore, getStore) => ({
	details: undefined,
	isFetched: false,
	set: (u) => {
		// Every formatter and dashboard request reads the zone from here, so
		// setting it where the user arrives covers them all.
		setDisplayTimeZone(effectiveTimeZone((u as { timezone?: string | null } | undefined)?.timezone));
		setStore(() => ({
			details: u,
			isFetched: true,
		}));
	},
	reset: () =>
		setStore(() => ({
			...getStore(),
			details: undefined,
			isFetched: false,
		})),
}));
