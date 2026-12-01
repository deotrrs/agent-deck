"use client";

// A compact menu like Claude Code's in VS Code: the button shows the current choice, the menu opens upward
// and lists each option with a one-line description.

import { useEffect, useRef, useState } from "react";

export interface PickerOption<T extends string> {
  id: T;
  label: string;
  hint?: string;
  disabled?: string; // why it can't be picked right now
}

export default function Picker<T extends string>({
  value,
  options,
  onChange,
  title,
  down,
  disabled,
}: {
  value: T;
  options: PickerOption<T>[];
  onChange: (v: T) => void;
  title: string; // menu heading and button label for screen readers, e.g. "Permission mode"
  down?: boolean; // open below the button instead of above (for fields near the top of a page)
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.id === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation(); // close the menu, not the chat window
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

  return (
    <div className="picker" ref={root}>
      <button
        type="button"
        className={`picker-btn ${open ? "on" : ""}`}
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${title}: ${current?.label}`}
        title={current?.hint}
      >
        {current?.label}
        <span className="picker-chev">▾</span>
      </button>
      {open && (
        <div className={`picker-menu ${down ? "down" : ""}`} role="listbox" aria-label={title}>
          <div className="picker-title">{title}</div>
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="option"
              aria-selected={o.id === value}
              className={`picker-opt ${o.id === value ? "on" : ""}`}
              disabled={!!o.disabled}
              onClick={() => {
                onChange(o.id);
                setOpen(false);
              }}
            >
              <span className="picker-check">{o.id === value ? "✓" : ""}</span>
              <span className="picker-text">
                <b>{o.label}</b>
                {(o.disabled || o.hint) && <small>{o.disabled ?? o.hint}</small>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
