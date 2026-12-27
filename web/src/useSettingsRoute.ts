import { useCallback, useEffect, useState } from "react";

/** The Settings page's address. Every other address is the Open Workspace's. */
const SETTINGS_PATH = "/settings";

const atSettingsPath = () => window.location.pathname === SETTINGS_PATH;

/**
 * Whether the Settings page is shown, and the way there and back. This is all the routing
 * k-bench has: the History API tells `/settings` from the rest, so a reload stays where it
 * was, and Back and Forward move between the two.
 */
export function useSettingsRoute() {
  const [onSettings, setOnSettings] = useState(atSettingsPath);

  useEffect(() => {
    const follow = () => setOnSettings(atSettingsPath());
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, []);

  const go = useCallback((settings: boolean) => {
    // Going where the owner already is adds nothing to Back.
    if (atSettingsPath() !== settings) {
      window.history.pushState(null, "", settings ? SETTINGS_PATH : "/");
    }
    setOnSettings(settings);
  }, []);
  const openSettings = useCallback(() => go(true), [go]);
  const leaveSettings = useCallback(() => go(false), [go]);

  return { onSettings, openSettings, leaveSettings };
}
