"use client";

import * as React from "react";
import { RiExpandDiagonalLine } from "react-icons/ri";
import { GrContract } from "react-icons/gr";

/** Expand / close control for chart cards, the same size and look everywhere on this page. */
export default function ChartExpandButton({ expanded, onClick }: { expanded: boolean; onClick: () => void }) {
    return (
        <button
            type="button"
            onClick={onClick}
            className="flex size-7 items-center justify-center rounded-[8px] text-text-secondary transition-colors hover:bg-secondary hover:text-text-primary"
            title={expanded ? "Close" : "Expand"}
            aria-label={expanded ? "Close" : "Expand"}
        >
            {expanded ? <GrContract className="size-3.5" /> : <RiExpandDiagonalLine className="size-4" />}
        </button>
    );
}
