/*
 * Collapsible help for a settings field or a table column.
 *
 * Settings pages used to print a sentence under almost every control, which made
 * the forms read as a wall of grey text. The explanation now sits behind a small
 * info button beside the field's name and opens on click, so the controls line up
 * without losing the guidance.
 *
 * The panel is portalled to the document body and positioned fixed. A settings
 * field can sit inside an `overflow-auto` card or a scrolling table, and an
 * absolutely positioned panel would be clipped by that container.
 */
"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** Props for {@link SettingInfo}. */
export interface SettingInfoProps {
  /** Name of the setting the explanation belongs to, used in the button label. */
  label: string;
  /** Explanation revealed when the button is pressed. */
  children: React.ReactNode;
}

/** Panel width in pixels, clamped to the viewport on very narrow screens. */
const PANEL_WIDTH = 256;

/** Rough panel height used to decide whether it opens above or below. */
const PANEL_ESTIMATE = 200;

/** Where the fixed panel should sit, relative to the button. */
type PanelPosition = {
  /** Distance from the viewport top when opening below. */
  top?: number;
  /** Distance from the viewport bottom when opening above. */
  bottom?: number;
  left: number;
  width: number;
};

/**
 * Renders an info button that toggles the explanation for a setting.
 *
 * The panel closes on a second click, on Escape, on a click anywhere outside, or
 * when the page or a container scrolls, so a fixed panel never drifts away from
 * its button.
 *
 * @param props - {@link SettingInfoProps}
 * @returns The info button and, while open, its explanation panel.
 */
export function SettingInfo({ label, children }: SettingInfoProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [position, setPosition] = useState<PanelPosition | null>(null);
  const containerRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLSpanElement>(null);
  const panelId = useId();

  /** Opens or closes the panel, choosing the side with room for it on screen. */
  function togglePanel() {
    if (isOpen) {
      setIsOpen(false);
      return;
    }

    const rect = buttonRef.current?.getBoundingClientRect();

    if (!rect) {
      return;
    }

    const width = Math.min(PANEL_WIDTH, window.innerWidth - 16);
    const left = Math.min(
      Math.max(8, rect.left),
      window.innerWidth - width - 8,
    );
    const openAbove =
      rect.bottom + PANEL_ESTIMATE + 8 > window.innerHeight &&
      rect.top > PANEL_ESTIMATE;

    setPosition({
      top: openAbove ? undefined : rect.bottom + 8,
      bottom: openAbove ? window.innerHeight - rect.top + 8 : undefined,
      left,
      width,
    });
    setIsOpen(true);
  }

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node;

      if (
        !containerRef.current?.contains(target) &&
        !panelRef.current?.contains(target)
      ) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    }

    function handleScroll() {
      setIsOpen(false);
    }

    function handleResize() {
      setIsOpen(false);
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleResize);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleResize);
    };
  }, [isOpen]);

  return (
    <span ref={containerRef} className="inline-flex">
      <button
        ref={buttonRef}
        type="button"
        aria-label={`About ${label}`}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        onClick={togglePanel}
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-600 text-slate-400 transition hover:border-slate-400 hover:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70"
      >
        {/*
          Drawn rather than the letter "i": the glyph's ink sits slightly off the
          line-box centre in the app font, which made some buttons look low.
        */}
        <svg
          viewBox="0 0 12 12"
          aria-hidden="true"
          className="h-3 w-3 fill-current"
        >
          <circle cx="6" cy="2.9" r="1.05" />
          <rect x="5.1" y="5.2" width="1.8" height="5" rx="0.9" />
        </svg>
      </button>

      {isOpen &&
        position &&
        createPortal(
          <span
            ref={panelRef}
            id={panelId}
            role="note"
            style={{
              top: position.top,
              bottom: position.bottom,
              left: position.left,
              width: position.width,
            }}
            className="fixed z-50 rounded-xl border border-slate-700 bg-slate-900 p-3 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-slate-300 shadow-2xl shadow-slate-950/60"
          >
            {children}
          </span>,
          document.body,
        )}
    </span>
  );
}
