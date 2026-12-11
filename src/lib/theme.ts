import { useState, useEffect, useCallback } from "react";
import { safeStorage } from "./safe-storage";

export type Theme = "light";

export const THEME_KEY = "melodymap-theme";

export const THEME_COLOR_LIGHT = "#FAF9FF"; // Purple Dream (Light)

const listeners = new Set<() => void>();
export let themeWriteSeq = 0;

/** Clear any legacy stored dark/auto choice and always return 'light'. */
export function getStoredTheme(): Theme {
  try {
    const val = safeStorage.getItem(THEME_KEY);
    if (val && val !== "light") {
      safeStorage.setItem(THEME_KEY, "light");
    }
  } catch {}
  return "light";
}

/** Always resolve to the Purple Dream light theme. */
export function resolveTheme(_mode?: Theme | string): "light" {
  return "light";
}

/** Apply light theme tokens to <html> and native Android chrome hints. */
export function applyTheme(_mode?: Theme | string): void {
  if (typeof document === "undefined") return;

  const root = document.documentElement;
  root.classList.remove("dark");
  root.classList.add("light");
  root.style.colorScheme = "light";

  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) {
    meta.content = THEME_COLOR_LIGHT;
  }

  if (typeof window !== "undefined") {
    const androidTheme = (
      window as unknown as { AndroidTheme?: { setStatusBarTheme?: (isLight: boolean) => void } }
    ).AndroidTheme;
    if (androidTheme?.setStatusBarTheme) {
      try {
        androidTheme.setStatusBarTheme(true);
      } catch {}
    }
  }
}

/** Persist light theme and synchronize document state. */
export function setStoredTheme(_mode: Theme | string = "light"): void {
  try {
    safeStorage.setItem(THEME_KEY, "light");
  } catch {}
  themeWriteSeq++;
  applyTheme("light");
  listeners.forEach((l) => l());
}

/** Light-only theme mode setter. */
export function setThemeMode(mode: Theme | string = "light"): void {
  setStoredTheme(mode);
}

/** React hook / listener subscription */
export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** React hook for theme state (light-only). */
export function useTheme(): {
  theme: Theme;
  resolvedTheme: "light";
  setTheme: (mode?: Theme | string) => void;
} {
  const [theme] = useState<Theme>(getStoredTheme);
  const resolvedTheme = "light" as const;

  useEffect(() => {
    applyTheme();
  }, []);

  const setTheme = useCallback((mode: Theme | string = "light") => {
    setStoredTheme(mode);
  }, []);

  return { theme, resolvedTheme, setTheme };
}
