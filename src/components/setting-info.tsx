/*
 * Collapsible help for a settings field.
 *
 * Settings pages used to print a sentence under almost every control, which made
 * the forms read as a wall of grey text. The explanation now sits behind a small
 * info button beside the field's name and opens on click, so the controls line up
 * without losing the guidance.
 */
"use client";

import { useEffect, useId, useRef, useState } from "react";

/** Props for {@link SettingInfo}. */
export interface SettingInfoProps {
  /** Name of the setting the explanation belongs to, used in the button label. */
  label: string;
  /** Explanation revealed when the button is pressed. */
  children: React.ReactNode;
}

/**
 * Renders an info button that toggles the explanation for a setting.
 *
 * The panel closes on a second click, on Escape, or on a click anywhere outside,
 * so an opened note never traps the pointer on the form.
 *
 * @param props - {@link SettingInfoProps}
 * @returns The info button and, while open, its explanation panel.
 */
export function SettingInfo({ label, children }: SettingInfoProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [placement, setPlacement] = useState({
    above: false,
    alignRight: false,
  });
  const containerRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  /** Opens the panel, choosing the side with room for it on screen. */
  function togglePanel() {
    if (!isOpen) {
      const rect = buttonRef.current?.getBoundingClientRect();

      if (rect) {
        setPlacement({
          // Roughly the tallest note these forms carry; flipping earlier is
          // harmless, being cut off by the viewport is not.
          above: rect.bottom + 240 > window.innerHeight && rect.top > 240,
          alignRight: rect.left + 272 > window.innerWidth,
        });
      }
    }

    setIsOpen((open) => !open);
  }

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  return (
    <span ref={containerRef} className="relative inline-flex">
      <button
        ref={buttonRef}
        type="button"
        aria-label={`About ${label}`}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        onClick={togglePanel}
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-600 text-[11px] font-bold leading-none text-slate-400 transition hover:border-slate-400 hover:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70"
      >
        <span aria-hidden="true">i</span>
      </button>

      {isOpen && (
        <span
          id={panelId}
          role="note"
          className={`absolute z-30 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-slate-900 p-3 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-slate-300 shadow-2xl shadow-slate-950/60 ${
            placement.above ? "bottom-full mb-2" : "top-full mt-2"
          } ${placement.alignRight ? "right-0" : "left-0"}`}
        >
          {children}
        </span>
      )}
    </span>
  );
}
