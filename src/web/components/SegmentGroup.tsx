import { useRef, type HTMLAttributes } from "react";
import { useSegmentFit, useSegmentThumb } from "../use-segment-thumb";

/** A group of segments (the `.ap-sides` buttons, for one) with V4's sliding
 *  thumb under the selected one. Pass the group's own role, label and class.
 *  `fit` lets the words of the segments not chosen go when the row is too
 *  narrow for them (useSegmentFit); the fit runs first, so the thumb is placed
 *  on the final widths. `fit="all"` is for a stylesheet that takes out every
 *  segment's word, not only those not chosen. */
export default function SegmentGroup({ fit = false, ...props }: HTMLAttributes<HTMLDivElement> & { fit?: boolean | "all" }) {
  const ref = useRef<HTMLDivElement>(null);
  useSegmentFit(ref, fit);
  useSegmentThumb(ref);
  return <div ref={ref} {...props} />;
}
