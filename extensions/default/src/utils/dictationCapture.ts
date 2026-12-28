/**
 * Capturing the slice a dictation is about (CreateReport#252, Daniel's
 * finding): a radiologist who dictates a note on a slice they never pressed R
 * on expects that slice to go along with the note. The capture is the
 * viewer's command (it needs the services), the dictation starts in the mic
 * and in its shortcut, so the command registers itself here and both ask for it.
 *
 * The slice is taken as the dictation starts and held here until CreateReport
 * has saved the note (CreateReport#427): sent at once, a dictation that was
 * discarded, or was only a click on the mic, left its image on the finding,
 * and it went into the next report without being chosen.
 */

/** Sends a slice already taken; null when there is nothing to send (already attached, no window). */
export type HeldCapture = (() => void | Promise<void>) | null;

let capture: (() => Promise<HeldCapture>) | null = null;
let held: Promise<HeldCapture> | null = null;

const warn = (error: unknown): null => {
  console.warn('Capture for the dictation failed:', (error as Error)?.message);
  return null;
};

/** Called once by the commands module with the capture it runs. */
export const registerDictationCapture = (run: () => Promise<HeldCapture>): void => {
  capture = run;
};

/**
 * Takes the active viewport for the chip's finding, unless it is already
 * attached there: called as a new dictation starts. Never in the way of the
 * dictation: whatever goes wrong is the capture's own business.
 */
export const captureForDictation = (): void => {
  held = null;
  try {
    held = capture ? capture().catch(warn) : null;
  } catch (error) {
    warn(error);
  }
};

/** The note was saved: its slice goes to the finding. */
export const sendHeldCapture = async (): Promise<void> => {
  const taken = held;
  held = null;
  try {
    const send = await taken;
    if (send) {
      await send();
    }
  } catch (error) {
    warn(error);
  }
};

/** The dictation came to nothing: neither does its slice. */
export const dropHeldCapture = (): void => {
  held = null;
};
