/**
 * Capturing the slice a dictation is about (CreateReport#252, Daniel's
 * finding): a radiologist who dictates a note on a slice they never pressed R
 * on expects that slice to go along with the note. The capture is the
 * viewer's command (it needs the services), the dictation starts in the mic
 * and in its shortcut, so the command registers itself here and both ask for it.
 */

let capture: (() => void) | null = null;

/** Called once by the commands module with the capture it runs. */
export const registerDictationCapture = (run: () => void): void => {
  capture = run;
};

/**
 * Captures the active viewport for the chip's finding, unless it is already
 * attached there: called as a new dictation starts. Never in the way of the
 * dictation: whatever goes wrong is the capture's own business.
 */
export const captureForDictation = (): void => {
  try {
    capture?.();
  } catch (error) {
    console.warn('Capture for the dictation failed:', (error as Error).message);
  }
};
