/**
 * Incremental Handoff Utility for CreateReport Integration (Issue #21)
 *
 * This utility enables OHIF to send viewport images incrementally to CreateReport
 * via postMessage, one image per button click. CreateReport collects the images
 * and the user manually triggers report generation.
 *
 * Two delivery channels (CreateReport#97):
 * - Opener channel (preferred): when this viewer was opened by the CreateReport
 *   main window, a CR_VIEWER_READY → CR_HELLO handshake establishes the app's
 *   window + origin, and images go straight into that window — no new tab.
 * - Tab channel (fallback): the legacy flow opens `<baseUrl>/handoff` in a
 *   named tab and posts there. Used when there is no (valid) opener.
 *
 * Messages are CR_ADD_IMAGE v2 (screenshot + `dicomRef` + a curated `meta`
 * excerpt) or v3, which adds `finding` — the finding the image was captured
 * for (CreateReport#26). Receivers ignore fields they do not know, so a v3
 * message degrades to v2 behaviour and the images still arrive.
 *
 * CR_HELLO may also carry `studyInstanceUid` + `nextFindingNumber`
 * (CreateReport#140): the finding number the app's case for that study is
 * already up to, so a new lesion in the chip does not reuse one the case
 * already has — on a reload, or when the case already held findings from the
 * board before this session started.
 */

import {
  buildCreateReportMessage,
  parseCreateReportImages,
  parseNoteResult,
  parseShowImage,
  type CreateReportAddNoteMessage,
  type CreateReportImagePayload,
  type CreateReportNoteResult,
  type CreateReportShowImage,
} from './buildCreateReportMessage';
import { useCreateReportFindingsStore } from '../stores/useCreateReportFindingsStore';

// ============================================================================
// Types
// ============================================================================

/**
 * The image plus everything that describes it. `finding` (v3) is optional —
 * without it the message stays v2-shaped.
 */
export type ImagePayload = CreateReportImagePayload;

export interface SendImageResult {
  success: boolean;
  imageNumber?: number;
  error?: string;
}

/**
 * Delivery-channel policy (CreateReport#99):
 * - 'auto'   — main-window channel on desktop, /handoff tab on mobile
 * - 'window' — always prefer the main-window channel when connected
 * - 'tab'    — always use the /handoff tab
 */
export type HandoffMode = 'auto' | 'window' | 'tab';

// ============================================================================
// Module-level State (persists across clicks)
// ============================================================================

const MAX_IMAGES = 10;
/** How often the app is told at most that this viewer is in use (CreateReport#269). */
const ACTIVE_EVERY_MS = 60_000;

let crWindow: Window | null = null;
let crReady = false;
let imageCount = 0;
let listenerSetup = false;
let currentOrigin: string | null = null;

// Opener channel state (CreateReport#97): the app window that opened this
// viewer, established via the CR_VIEWER_READY → CR_HELLO handshake.
let appWindow: Window | null = null;
let appOrigin: string | null = null;
let handshakeSetup = false;
/** A CreateReport main window answered at some point this session. */
let everConnected = false;
/**
 * The main window said, in its CR_HELLO, that it takes notes (`notes: true`,
 * CreateReport#182). An app that predates it — or /handoff, which has no case
 * — would leave every dictation unanswered, so the mic waits for this.
 */
let appTakesNotes = false;
/** Some main window this session took notes — a kept recording can go back to one. */
let everTookNotes = false;
/** Shows a slice the app asks for (CreateReport#458); set once the viewer's services exist. */
let showImage:
  | ((image: CreateReportShowImage) => Promise<'shown' | 'other-study' | 'not-found'>)
  | null = null;
/** Counts CR_HELLOs, so a reconnect can wait for a fresh one. */
let helloCount = 0;

// Who wants to hear about the app connection and about note answers
// (CreateReport#183) — the mic follows both.
const connectionListeners = new Set<() => void>();
const noteResultListeners = new Set<(result: CreateReportNoteResult) => void>();

// The study images are currently being sent for — the per-session image
// counter resets when the user moves on to another study.
let currentStudyUid: string | null = null;

// ============================================================================
// Opener Handshake (CreateReport#97)
// ============================================================================

/**
 * Establishes the direct channel to the CreateReport main window, if this
 * viewer was opened by one. Idempotent; call once at app init.
 *
 * Flow: viewer posts CR_VIEWER_READY to its opener (no payload, so '*' is
 * safe). The app answers CR_HELLO; `event.origin` — validated against the
 * allowlist — tells us where to target subsequent CR_ADD_IMAGE posts, since
 * `opener.origin` is not readable cross-origin.
 *
 * @param allowedAppOrigins - Origins CreateReport may answer from
 */
export const initAppHandshake = (allowedAppOrigins: string[]): void => {
  if (handshakeSetup) {
    return;
  }
  if (!window.opener) {
    // Standalone viewer (bookmark, direct URL) — tab channel will be used
    return;
  }
  handshakeSetup = true;

  window.addEventListener('message', (event: MessageEvent) => {
    // A note's answer (CreateReport#183) — only from the window the notes
    // went to, never from anyone else who can post to this one.
    if (event.data?.type === 'CR_NOTE_RESULT') {
      if (!appOrigin || event.origin !== appOrigin || event.source !== appWindow) {
        return;
      }
      const result = parseNoteResult(event.data);
      if (result) {
        noteResultListeners.forEach(listener => listener(result));
      }
      return;
    }
    // The slice of a key image in the report (CreateReport#458), from the window
    // that said hello. The app waits only briefly for a first word: without one it
    // opens the study again on the slice, and what this window holds would be lost.
    if (event.data?.type === 'CR_SHOW_IMAGE') {
      if (!appOrigin || event.origin !== appOrigin || event.source !== appWindow) {
        return;
      }
      const image = parseShowImage(event.data);
      if (image && showImage) {
        void answerShowImage(image, appWindow!, appOrigin);
      }
      return;
    }
    // What each finding holds now (CreateReport#364): sent after a key image
    // or a finding was deleted, moved or merged there, and after each
    // handshake — from the window that said hello, and from no one else.
    if (event.data?.type === 'CR_IMAGES') {
      if (!appOrigin || event.origin !== appOrigin || event.source !== appWindow) {
        return;
      }
      const images = parseCreateReportImages(event.data);
      if (images) {
        useCreateReportFindingsStore
          .getState()
          .applyCreateReportImages(images.studyInstanceUid, images.findings, images.overview);
        // Images deleted there give their sends back, or a study that reached
        // the limit once refused every further one.
        if (images.studyInstanceUid === currentStudyUid) {
          const session = useCreateReportFindingsStore.getState().byStudy[images.studyInstanceUid];
          const held = session?.findings.reduce((sum, f) => sum + f.imageCount, 0) ?? imageCount;
          imageCount = Math.min(imageCount, held);
        }
      }
      return;
    }
    if (event.data?.type !== 'CR_HELLO') {
      return;
    }
    if (!allowedAppOrigins.includes(event.origin)) {
      console.warn(`⚠️ CR_HELLO from unexpected origin ignored: ${event.origin}`);
      return;
    }
    appWindow = event.source as Window;
    appOrigin = event.origin;
    everConnected = true;
    appTakesNotes = (event.data as { notes?: unknown }).notes === true;
    everTookNotes = everTookNotes || appTakesNotes;
    helloCount += 1;
    console.log('🤝 CreateReport main window connected:', appOrigin);
    connectionListeners.forEach(listener => listener());

    const { studyInstanceUid, nextFindingNumber } = event.data as {
      studyInstanceUid?: unknown;
      nextFindingNumber?: unknown;
    };
    if (
      typeof studyInstanceUid === 'string' &&
      studyInstanceUid.length > 0 &&
      typeof nextFindingNumber === 'number' &&
      Number.isInteger(nextFindingNumber) &&
      nextFindingNumber > 0
    ) {
      console.log(
        `🔢 CreateReport: next finding number for ${studyInstanceUid} is ${nextFindingNumber}`
      );
      useCreateReportFindingsStore
        .getState()
        .setBaseFindingNumber(studyInstanceUid, nextFindingNumber);
    }
  });

  const announce = () => {
    const target = appWindow && !appWindow.closed ? appWindow : window.opener;
    try {
      target?.postMessage({ type: 'CR_VIEWER_READY' }, '*');
    } catch (error) {
      console.warn('Failed to announce viewer to opener:', error);
    }
  };
  announce();
  // And each time the radiologist comes back to this window: the app window may
  // have been reloaded meanwhile and no longer know this viewer, so it could
  // not say which images it holds (CreateReport#364).
  window.addEventListener('focus', announce);

  // Reading here is using CreateReport, whose sign-in otherwise ends after its
  // idle limit (CreateReport#269): said at most once a minute, to the window
  // that answered. An app that does not know the message ignores it.
  let lastActive = -Infinity;
  const active = () => {
    if (!hasAppConnection() || Date.now() - lastActive < ACTIVE_EVERY_MS) {
      return;
    }
    lastActive = Date.now();
    try {
      appWindow!.postMessage({ type: 'CR_VIEWER_ACTIVE' }, appOrigin!);
    } catch (_error) {
      // Gone meanwhile: nobody is signed in there.
    }
  };
  // Captured: the viewport tools stop some of these from bubbling.
  for (const name of ['pointerdown', 'wheel', 'keydown', 'touchstart']) {
    window.addEventListener(name, active, { capture: true, passive: true });
  }
};

/** Who shows a slice the app asks for. */
export const onShowImage = (show: typeof showImage): void => {
  showImage = show;
};

const answerShowImage = async (
  image: CreateReportShowImage,
  app: Window,
  origin: string
): Promise<void> => {
  const answer = (status: string) =>
    app.postMessage({ type: 'CR_SHOW_RESULT', requestId: image.requestId, status }, origin);
  try {
    // `other-study` is known at once; anything else may have to wait for a series.
    const result = showImage!(image);
    const first = await Promise.race([
      result,
      new Promise<null>(resolve => setTimeout(() => resolve(null), 50)),
    ]);
    if (first === null) {
      answer('looking');
    }
    answer(await result);
  } catch (error) {
    console.warn('CreateReport: the slice could not be shown:', error);
    answer('not-found');
  }
};

/** True when the direct channel to the CreateReport main window is usable. */
export const hasAppConnection = (): boolean => {
  return !!appWindow && !appWindow.closed && !!appOrigin;
};

/**
 * True when the main window that answered takes notes (`notes: true` in its
 * CR_HELLO) and is still there — what sending a dictation needs.
 */
export const hasNotesConnection = (): boolean => hasAppConnection() && appTakesNotes;

/**
 * The window that answered does not take notes, and none did this session:
 * an app older than CreateReport#182. The mic stays hidden — every dictation
 * would end unanswered.
 */
export const appRefusesNotes = (): boolean => everConnected && !everTookNotes;

/**
 * Whether the mic may record: a main window that takes notes is there, or was
 * — a recording made after it went away is kept, and Try again finds or opens
 * it. The button and the Alt+M shortcut both ask this.
 */
export const canDictate = (): boolean =>
  // A window there that says it does not take notes (rolled back) is no
  // place for a recording; one that went away is, as Try again finds it.
  hasNotesConnection() || (everTookNotes && !hasAppConnection());

/**
 * How long `reconnectToApp` waits for the main window to answer — long enough
 * for a login in a window it opened. The radiologist can stop waiting sooner.
 */
const RECONNECT_TIMEOUT_MS = 180_000;

/**
 * Finds a CreateReport main window that takes notes again (CreateReport#183)
 * and resolves true once it answered CR_HELLO:
 * - still connected, but it did not answer a note (reloaded onto its login,
 *   still mounting): announced to again, and a fresh CR_HELLO waited for;
 * - gone, but the window that opened this viewer is still there: the same;
 * - no window at all: one is opened — inside the click that asked, or the
 *   browser blocks it as a popup — on the address of the app that answered
 *   before (`baseUrl` only if none ever did), so a recording from a dev
 *   session goes back to dev. That is a new tab even when the radiologist
 *   has CreateReport open in another one: a window this one neither opened
 *   nor was opened by cannot be found by name.
 * False when the window is closed, does not answer in time, or answers
 * without `notes: true` (rolled back to an older app) — no point waiting.
 */
export const reconnectToApp = (baseUrl: string): Promise<boolean> => {
  let target: Window | null = appWindow && !appWindow.closed ? appWindow : null;
  if (!target) {
    try {
      target = window.opener && !window.opener.closed ? window.opener : null;
    } catch (_error) {
      target = null;
    }
  }
  if (!target) {
    target = window.open(`${appOrigin ?? baseUrl}/`, 'createreport-app');
  }
  if (!target) {
    return Promise.resolve(false);
  }
  const answered = helloCount;
  const announce = () => {
    try {
      target!.postMessage({ type: 'CR_VIEWER_READY' }, '*');
    } catch (_error) {
      // Not loaded yet, or gone; the next round tries again.
    }
  };
  announce();
  const started = Date.now();
  return new Promise(resolve => {
    const timer = setInterval(() => {
      if (helloCount > answered) {
        clearInterval(timer);
        resolve(hasNotesConnection());
      } else if (target!.closed || Date.now() - started > RECONNECT_TIMEOUT_MS) {
        clearInterval(timer);
        resolve(false);
      } else {
        announce();
      }
    }, 700);
  });
};

/**
 * Called whenever the main window connects (CR_HELLO). Its closing is not an
 * event a window can hear from another, so `hasAppConnection` is asked again
 * whenever it matters. Returns the unsubscribe.
 */
export const onAppConnectionChange = (listener: () => void): (() => void) => {
  connectionListeners.add(listener);
  return () => connectionListeners.delete(listener);
};

/** Called with every `CR_NOTE_RESULT` from the main window (CreateReport#183). */
export const onNoteResult = (listener: (result: CreateReportNoteResult) => void): (() => void) => {
  noteResultListeners.add(listener);
  return () => noteResultListeners.delete(listener);
};

/**
 * Sends a dictation to the CreateReport main window (CreateReport#183). Notes
 * only travel on the opener channel: the /handoff tab has no case to add them
 * to. False when there is no such window to send to.
 */
export const sendNoteToApp = (message: CreateReportAddNoteMessage): boolean => {
  if (!hasNotesConnection()) {
    return false;
  }
  try {
    appWindow!.postMessage(message, appOrigin!, [message.arrayBuffer]);
    return true;
  } catch (error) {
    console.error('Failed to send a note to CreateReport:', (error as Error).message);
    return false;
  }
};

/**
 * Phone/tablet heuristic (CreateReport#99): coarse pointer + small viewport.
 * There is no side-by-side window layout on these devices, so images sent to
 * the main window would land in an invisible background tab.
 */
export const isMobileDevice = (): boolean => {
  return (
    typeof window !== 'undefined' &&
    !!window.matchMedia?.('(pointer: coarse) and (max-width: 1024px)').matches
  );
};

/**
 * Resolves which channel to use for the next send (CreateReport#99).
 * The tab channel is the answer whenever this returns false.
 */
export const shouldUseAppChannel = (mode: HandoffMode = 'auto'): boolean => {
  if (mode === 'tab') {
    return false;
  }
  if (mode === 'window') {
    return hasAppConnection();
  }
  return hasAppConnection() && !isMobileDevice();
};

// ============================================================================
// CR_READY Listener Setup
// ============================================================================

/**
 * Sets up the CR_READY message listener (idempotent).
 * Should be called once when the app initializes or on first use.
 *
 * @param baseUrl - CreateReport base URL (used for origin validation)
 */
export const setupCRReadyListener = (baseUrl: string): void => {
  const origin = new URL(baseUrl).origin;

  // If already set up for the same origin, skip
  if (listenerSetup && currentOrigin === origin) {
    return;
  }

  // Update origin tracking
  currentOrigin = origin;

  const handler = (event: MessageEvent) => {
    // Validate origin
    if (event.origin !== currentOrigin) {
      return;
    }

    if (event.data?.type === 'CR_READY') {
      console.log('✅ CreateReport is ready (CR_READY received)');
      crReady = true;
    }
  };

  window.addEventListener('message', handler);
  listenerSetup = true;
};

// ============================================================================
// Tab Management
// ============================================================================

/**
 * Opens CreateReport in a new tab or reuses an existing one.
 * MUST be called synchronously within a user click handler to avoid popup blockers.
 *
 * @param baseUrl - CreateReport base URL
 * @param options - focus: bring an already-open tab to the foreground
 *   (CreateReport#99, mobile). Uses `window.open('', name)` — an empty URL
 *   focuses the named tab WITHOUT re-navigating, so collected images survive.
 * @returns The CreateReport window, or null if blocked
 */
export const openOrReuseCreateReportTab = (
  baseUrl: string,
  options?: { focus?: boolean }
): Window | null => {
  // Ensure listener is set up
  setupCRReadyListener(baseUrl);

  // Check if we already have an open tab
  if (crWindow && !crWindow.closed) {
    if (options?.focus) {
      try {
        window.open('', 'createreport');
        crWindow.focus();
      } catch {
        // Focus is best effort — some browsers refuse it outside a gesture
      }
    }
    // Tab is still open, reuse it
    return crWindow;
  }

  // Open a new tab (must be synchronous in click handler!)
  const handoffUrl = `${baseUrl}/handoff`;
  crWindow = window.open(handoffUrl, 'createreport');

  if (crWindow) {
    // Reset state for new session
    crReady = false;
    imageCount = 0;
    console.log(`📂 Opened CreateReport tab: ${handoffUrl}`);
  } else {
    console.warn('❌ Popup was blocked by the browser');
  }

  return crWindow;
};

// ============================================================================
// Image Sending
// ============================================================================

/**
 * Checks if more images can be sent (respects MAX_IMAGES limit).
 */
export const canSendMore = (): boolean => {
  return imageCount < MAX_IMAGES;
};

/**
 * Returns the current image count.
 */
export const getImageCount = (): number => {
  return imageCount;
};

/**
 * Returns the maximum allowed images.
 */
export const getMaxImages = (): number => {
  return MAX_IMAGES;
};

/**
 * Waits for CR_READY with a timeout.
 * Resolves to true if ready, false if timeout.
 *
 * @param timeoutMs - Timeout in milliseconds (default: 5000)
 */
export const waitForReady = (timeoutMs: number = 5000): Promise<boolean> => {
  return new Promise(resolve => {
    if (crReady) {
      resolve(true);
      return;
    }

    const start = Date.now();
    const interval = setInterval(() => {
      if (crReady) {
        clearInterval(interval);
        resolve(true);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(interval);
        console.warn(`⏱️ CR_READY timeout after ${timeoutMs}ms, proceeding anyway`);
        resolve(false);
      }
    }, 100);
  });
};

/**
 * Sends a viewport image to CreateReport via postMessage.
 *
 * Prefers the direct channel to the app's main window (opener handshake,
 * CreateReport#97); falls back to the /handoff tab opened by
 * openOrReuseCreateReportTab(). v2 payload fields (dicomRef, meta) ride along
 * on both channels — v1 receivers ignore them.
 *
 * @param baseUrl - CreateReport base URL (used for the tab channel's targetOrigin)
 * @param payload - The image payload (arrayBuffer, fileName, mimeType, dicomRef?, meta?)
 * @param mode - delivery-channel policy (CreateReport#99), default 'auto'
 * @returns Result indicating success/failure and image number
 */
export const sendViewportImage = async (
  baseUrl: string,
  payload: ImagePayload,
  mode: HandoffMode = 'auto'
): Promise<SendImageResult> => {
  const useAppChannel = shouldUseAppChannel(mode);

  // Tab channel needs its window (opened synchronously in the click handler)
  if (!useAppChannel && (!crWindow || crWindow.closed)) {
    return {
      success: false,
      error: 'CreateReport tab is not open. Please click again to open it.',
    };
  }

  // Moving on to a different study starts a fresh image session
  const studyUid = payload.dicomRef?.studyInstanceUid || null;
  if (studyUid && currentStudyUid && studyUid !== currentStudyUid) {
    imageCount = 0;
    console.log('🔄 Study changed — image counter reset');
  }
  if (studyUid) {
    currentStudyUid = studyUid;
  }

  // Check limit
  if (!canSendMore()) {
    return {
      success: false,
      error: `Maximum ${MAX_IMAGES} images reached. Please use the images in CreateReport.`,
    };
  }

  // Tab channel only: wait for CR_READY (the app channel is handshake-proven)
  if (!useAppChannel && !crReady) {
    await waitForReady(3000);
  }

  const targetWindow = useAppChannel ? appWindow! : crWindow!;
  const targetOrigin = useAppChannel ? appOrigin! : new URL(baseUrl).origin;

  try {
    // Send the image via postMessage with transferable ArrayBuffer
    targetWindow.postMessage(
      buildCreateReportMessage(payload),
      targetOrigin,
      [payload.arrayBuffer] // Transfer the ArrayBuffer (zero-copy)
    );

    imageCount++;

    console.log(
      `📤 Image ${imageCount}/${MAX_IMAGES} sent to CreateReport (${useAppChannel ? 'main window' : 'handoff tab'})`
    );

    return {
      success: true,
      imageNumber: imageCount,
    };
  } catch (error) {
    console.error('Failed to send image to CreateReport:', error);
    return {
      success: false,
      error: (error as Error).message || 'Failed to send image',
    };
  }
};

// ============================================================================
// Session Reset (for testing or explicit reset)
// ============================================================================

/**
 * Resets the session state. Useful for testing or when starting fresh.
 * Does NOT close the CreateReport tab.
 */
export const resetSession = (): void => {
  crReady = false;
  imageCount = 0;
  console.log('🔄 CreateReport session state reset');
};

/**
 * Closes the CreateReport tab and resets all state.
 */
export const closeAndReset = (): void => {
  if (crWindow && !crWindow.closed) {
    crWindow.close();
  }
  crWindow = null;
  crReady = false;
  imageCount = 0;
  console.log('🔄 CreateReport tab closed and session reset');
};

// ============================================================================
// Exports
// ============================================================================

export default {
  initAppHandshake,
  hasAppConnection,
  onAppConnectionChange,
  onNoteResult,
  sendNoteToApp,
  hasNotesConnection,
  appRefusesNotes,
  canDictate,
  reconnectToApp,
  isMobileDevice,
  shouldUseAppChannel,
  setupCRReadyListener,
  openOrReuseCreateReportTab,
  canSendMore,
  getImageCount,
  getMaxImages,
  waitForReady,
  sendViewportImage,
  resetSession,
  closeAndReset,
};
