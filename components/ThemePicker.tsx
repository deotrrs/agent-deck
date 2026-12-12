"use client";

// Colour theme menu in the top bar. The theme is data-theme on <html> (set before paint by the script in
// app/layout.tsx) and saved in localStorage; the colours themselves live in app/globals.css.

import { useEffect, useRef, useState } from "react";
import { THEME_KEY, THEMES, type ThemeId } from "@/lib/types";

const isTheme = (v: string | undefined): v is ThemeId => THEMES.some((t) => t.id === v);

export default function ThemePicker() {
  const [theme, setTheme] = useState<ThemeId>(THEMES[0].id);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = document.documentElement.dataset.theme;
    if (isTheme(t)) setTheme(t);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const pick = (id: ThemeId) => {
    document.documentElement.dataset.theme = id;
    try {
      localStorage.setItem(THEME_KEY, id);
    } catch {
      /* ignore */
    }
    setTheme(id);
    setOpen(false);
  };

  const current = THEMES.find((t) => t.id === theme) ?? THEMES[0];
  return (
    <div className="picker theme-picker" ref={root}>
      <button
        type="button"
        className={`theme-btn ${open ? "on" : ""}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Theme: ${current.name}`}
        title={`Theme: ${current.name}`}
      >
        <span className="theme-swatch" data-theme={current.id} aria-hidden />
      </button>
      {open && (
        <div className="picker-menu down theme-menu" role="listbox" aria-label="Theme">
          <div className="picker-title">Theme</div>
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="option"
              aria-selected={t.id === theme}
              className={`picker-opt ${t.id === theme ? "on" : ""}`}
              onClick={() => pick(t.id)}
            >
              <span className="theme-swatch" data-theme={t.id} aria-hidden />
              <b>{t.name}</b>
              {t.id === theme && <span className="theme-check">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
