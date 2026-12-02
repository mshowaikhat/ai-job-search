import { ICON_PATHS } from "./icon-paths.ts";

export type Fit = "strong" | "good" | "moderate" | "weak" | "poor";

// How much of the disc is filled for each band, clockwise from the top. Strong is the full disc with a check.
const WEDGE: Record<Exclude<Fit, "strong" | "poor">, string> = {
  good: "M8 8V1.2A6.8 6.8 0 1 1 1.2 8Z",
  moderate: "M8 8V1.2A6.8 6.8 0 0 1 8 14.8Z",
  weak: "M8 8V1.2A6.8 6.8 0 0 1 14.8 8Z",
};

// The mark beside a fit word: one shape per band, so the band reads without colour, and a quiet colour for the top
// three (the --fit-* tokens) so a strong match is found at a glance. Always shown with its word.
export function FitMark({ fit, size = 15 }: { fit: Fit; size?: number }) {
  if (fit === "strong") {
    return (
      <svg className="fit" data-fit={fit} width={size} height={size} viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
        <path d={ICON_PATHS["check-circle-fill"][0]} />
      </svg>
    );
  }
  return (
    <svg className="fit" data-fit={fit} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      {fit !== "poor" && <path d={WEDGE[fit]} fill="currentColor" />}
    </svg>
  );
}
