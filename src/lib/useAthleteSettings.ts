import { useEffect, useState } from "react";
import { load, provider } from "../data";
import type { AthleteSettings } from "../data/types";
import { useDataSource } from "../data/useSummitData";

/** Loads and saves athlete settings; saving re-runs the analysis and reloads every page. */
export function useAthleteSettings() {
  const [settings, setSettings] = useState<AthleteSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Re-read when the data source is decided or changes: demo and personal settings are separate.
  const source = useDataSource();
  useEffect(() => {
    let live = true;
    provider().getSettings().then((s) => live && setSettings(s), (e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [source]);
  const save = async (next: AthleteSettings) => {
    setSaving(true);
    setError(null);
    try {
      setSettings(await provider().saveSettings(next));
      await load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
      return false;
    } finally {
      setSaving(false);
    }
  };
  return { settings, error, saving, save };
}
