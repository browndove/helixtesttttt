"use client";

import { RiExpandDiagonalLine } from "react-icons/ri";
import { GrContract } from "react-icons/gr";

/** Expand / exit-fullscreen button for card headings. */
export default function ExpandButton({ expanded, onClick }: { expanded: boolean; onClick: () => void }) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-label={expanded ? "Exit full screen" : "Full screen"}
            title={expanded ? "Exit full screen" : "Full screen"}
            className="flex size-[28px] items-center justify-center rounded-[8px] bg-tertiary text-text-primary transition-colors hover:bg-quaternary"
        >
            {expanded ? <GrContract className="size-3.5" /> : <RiExpandDiagonalLine className="size-3.5" />}
        </button>
    );
}
