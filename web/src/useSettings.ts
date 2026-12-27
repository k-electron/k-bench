import { createContext, useContext } from "react";
import { DEFAULT_SETTINGS, type Settings } from "../../src/shared/settings.ts";

const SettingsContext = createContext<Settings>(DEFAULT_SETTINGS);

/** Gives every component below it the owner's Settings in force (see `useSettings`). */
export const SettingsProvider = SettingsContext.Provider;

/** The owner's Settings in force, from the nearest `SettingsProvider`. */
export function useSettings(): Settings {
  return useContext(SettingsContext);
}
