/*
 * The badge shown in the Members Settings Title column.
 *
 * The column needs a read-only representation for members who cannot edit it;
 * the name renderer has its own inline version so it can sit beside a display
 * name without a wrapper element.
 */
import type { MemberHonor } from "@/lib/member-titles";

/**
 * Renders a title badge, or N/A when the member has no title.
 *
 * @param props.honor - The effective title to show.
 * @returns The badge markup.
 */
export function MemberTitleBadge({ honor }: { honor: MemberHonor }) {
  if (honor === "champion") {
    return (
      <span
        role="img"
        aria-label="Champion"
        title="Champion"
        className="text-base"
      >
        👑
      </span>
    );
  }

  if (honor === "elite") {
    return (
      <span
        title="Elite Four"
        className="inline-flex rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-300"
      >
        E4
      </span>
    );
  }

  if (honor === "toilet") {
    return (
      <span
        role="img"
        aria-label="Toilet Bowl"
        title="Toilet Bowl"
        className="text-base"
      >
        🚽
      </span>
    );
  }

  return <span className="text-xs text-slate-500">N/A</span>;
}
