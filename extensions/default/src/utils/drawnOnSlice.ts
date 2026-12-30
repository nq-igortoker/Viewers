/** What of a measurement can be seen on the slice it was drawn on. */
interface Drawn {
  uid: string;
  SOPInstanceUID?: string;
  frameNumber?: number;
  referencedImageId?: string;
  label?: string;
  isVisible?: boolean;
  points?: ArrayLike<number>[];
}

/**
 * The frame as `getViewportDicomContext` reads it, from the image: an ordinary multi-frame file's
 * measurements all name frame 1.
 */
const frameOf = ({ referencedImageId, frameNumber }: Drawn): number => {
  const inImageId = referencedImageId?.match(/\/frames\/(\d+)$/);
  return inImageId ? parseInt(inImageId[1], 10) : (frameNumber ?? 1);
};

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
        m.SOPInstanceUID === sopInstanceUid && frameOf(m) === frameNumber && m.isVisible !== false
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
