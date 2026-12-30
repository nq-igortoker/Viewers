/** What of a measurement can be seen on the slice it was drawn on. */
interface Drawn {
  uid: string;
  SOPInstanceUID?: string;
  frameNumber?: number;
  label?: string;
  isVisible?: boolean;
  points?: ArrayLike<number>[];
}

/**
 * What is drawn on a slice, as text to compare (CreateReport#461): it changes when a measurement there
 * is added, moved, renamed, hidden or removed, and is empty when nothing is drawn. The measured value is
 * left out: it may be worked out a moment after the line is drawn, and follows from the points.
 */
export const drawnOnSlice = (
  measurements: Drawn[],
  sopInstanceUid: string,
  frameNumber = 1
): string =>
  measurements
    .filter(
      m =>
        m.SOPInstanceUID === sopInstanceUid &&
        (m.frameNumber ?? 1) === frameNumber &&
        m.isVisible !== false
    )
    .map(m =>
      JSON.stringify([
        m.uid,
        m.label ?? '',
        (m.points ?? []).map(point => Array.from(point, n => Math.round(n * 100) / 100)),
      ])
    )
    .sort()
    .join('\n');
