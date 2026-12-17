import { useEffect, useRef } from 'react';

/**
 * Settings are read in more than one place: the settings page edits them, and
 * the shell reads the feature flags that decide which sections and routes
 * exist. Each holds its own copy, so a save has to say so, or the shell keeps
 * the flags it read at load and a section switched on in Settings sends every
 * link to it back home until the page is reloaded.
 */
const SETTINGS_CHANGED = 'atalaia:settings-changed';

/** Tell every listener that the settings were just saved. */
export function announceSettingsChanged(): void {
  window.dispatchEvent(new Event(SETTINGS_CHANGED));
}

/** Run `onChange` whenever the settings are saved anywhere in the console. */
export function useSettingsChanged(onChange: () => void): void {
  // Read through a ref so a caller passing a fresh function each render does
  // not re-subscribe on every render.
  const callback = useRef(onChange);
  callback.current = onChange;

  useEffect(() => {
    const listener = () => callback.current();
    window.addEventListener(SETTINGS_CHANGED, listener);
    return () => window.removeEventListener(SETTINGS_CHANGED, listener);
  }, []);
}
