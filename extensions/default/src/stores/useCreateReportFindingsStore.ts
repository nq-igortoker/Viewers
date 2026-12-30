import { create } from 'zustand';
import { devtools } from 'zustand/middleware';

import type { FindingKind, FindingRef } from '../utils/buildCreateReportMessage';

/**
 * Session-scoped findings for the CreateReport handoff (CreateReport#26).
 *
 * The radiologist declares which finding a key image belongs to at capture
 * time, because it cannot be inferred: the same lesion looks completely
 * different in T1 and T2. This store holds that declaration for the length of
 * one viewer session; CreateReport owns the durable version and is where
 * regrouping happens. Nothing here is ever sent back from CreateReport.
 *
 * `lesion` survives as the `kind` value and in `createLesion`: it is the
 * historical name for a finding, kept because it is on the wire
 * (CreateReport#144).
 */

const DEBUG_STORE = false;

export interface Finding extends FindingRef {
  /** How many key images have been captured against this finding. */
  imageCount: number;
  /**
   * Which DICOM instances are already attached, so the same image cannot be
   * captured twice for the same finding by an accidental second press of R.
   * Capturing it for a *different* finding stays allowed.
   */
  imageKeys: string[];
  /**
   * A note dictated for it has reached CreateReport (CreateReport#183), which
   * created the finding for it if it had none — so, like one with an image,
   * it has a number of its own there and is never renumbered here.
   */
  noted?: boolean;
  /**
   * CreateReport has heard of it: an image of it reached CreateReport once
   * (CreateReport#364). Its number is CreateReport's from then on, even after
   * every image of it was deleted there and `imageCount` went back to 0.
   */
  known?: boolean;
}

/**
 * How a finding is named on screen and in notifications: the radiologist's own
 * label when they gave one, otherwise the running number.
 *
 * The word is "Finding", not "Lesion" (CreateReport#144). A group can hold a
 * normal variant, a diffuse change or a region that was checked and found
 * unremarkable, so "Lesion 2" would assert a pathology the radiologist has
 * not. CreateReport shows the same word on the board, in both of its UI
 * languages, so the two monitors agree.
 */
export const findingLabel = (finding: Finding): string => {
  if (finding.label) {
    return finding.label;
  }
  return finding.kind === 'overview' ? 'Overview' : `Finding ${finding.index}`;
};

/** One study's findings and which of them is selected. */
export interface StudySession {
  findings: Finding[];
  activeFindingId: string | null;
  /**
   * The index the next lesion `createLesion` adds to this study will get
   * (CreateReport#140). 1 until CreateReport says otherwise: a case already
   * holding findings — from the grouping board or an earlier viewer session —
   * would otherwise have its first *viewer-session* lesion collide with one
   * it already has, labelled identically but filed as a second, separate one.
   */
  nextLesionNumber: number;
}

export interface CreateReportFindingsState {
  /**
   * Every study this session has seen, keyed by StudyInstanceUID.
   *
   * Reading a follow-up puts a current and a prior study on screen together,
   * and clicking between their viewports tells the store about each in turn.
   * Holding one list meant the second click discarded the first study's
   * findings; they are kept side by side now (CreateReport#129).
   */
  byStudy: Record<string, StudySession>;
  /**
   * A base finding number CreateReport sent for a study not yet in `byStudy`
   * (CreateReport#140) — the handshake can resolve before OHIF reports which
   * study is on screen. Consumed and cleared the moment that study starts.
   */
  pendingBaseNumbers: Record<string, number>;
  /**
   * The active study's findings, mirrored out of `byStudy` so components can
   * keep subscribing to a plain array. Written only by `commit`.
   */
  findings: Finding[];
  activeFindingId: string | null;
  /** Which study is on screen, and therefore which session the mirrors show. */
  studyInstanceUid: string | null;

  /** Adds a numbered finding with the next running number and makes it active. */
  createLesion: (label?: string) => Finding;
  /** Returns the study's single overview finding, creating it on first use. */
  ensureOverview: () => Finding;
  /**
   * Returns the study's first numbered finding, creating it on first use.
   *
   * Named for the word the UI uses rather than matching `createLesion`
   * (CreateReport#144): `lesion` survives only where it is already on the
   * wire, and a symbol added today has no reason to inherit it.
   */
  ensureFirstFinding: () => Finding;
  /** Activates an existing finding. Unknown ids are ignored. */
  setActiveFinding: (id: string) => void;
  /** Records that a key image was captured against a finding, and what was drawn on it (`drawnOnSlice`). */
  registerImage: (id: string, imageKey?: string, studyInstanceUid?: string, drawn?: string) => void;
  /**
   * Whether this exact image is already attached to that finding. Like
   * `registerImage`, of the study named, or the active one: an image that waits
   * for its dictation goes after the radiologist may have clicked into another
   * viewport (CreateReport#427). With something else drawn on it than when it
   * was last sent, it is another image (CreateReport#461).
   */
  hasImage: (id: string, imageKey: string, studyInstanceUid?: string, drawn?: string) => boolean;
  /** Whether this instance is attached to a finding and was last sent at `since` or later. */
  hasImageSince: (
    id: string,
    imageKey: string,
    studyInstanceUid: string | undefined,
    since: number
  ) => boolean;
  /**
   * Replaces what each finding of a study holds with what CreateReport says
   * it holds now (CreateReport#364, `CR_IMAGES`): the duplicate guard only
   * ever grew, so an image deleted there, or a finding deleted or merged,
   * kept being refused here as "already attached", and the counts stayed as
   * they were. `findings` by this viewer's finding ids, `overview` for the
   * study's overview; a finding not listed holds nothing any more. An image
   * captured in the last `IN_FLIGHT_MS` is kept even when not listed: it may
   * still be on its way to CreateReport.
   */
  applyCreateReportImages: (
    studyInstanceUid: string,
    findings: Record<string, string[]>,
    overview: string[]
  ) => void;
  /**
   * Records that a note dictated for a finding was saved in CreateReport
   * (CreateReport#183). Names the study, not the active one: the answer can
   * come back after the radiologist clicked into another viewport.
   */
  registerNote: (studyInstanceUid: string, id: string) => void;
  /**
   * Applies a finding number CreateReport sent for a study (CreateReport#140,
   * CR_HELLO). A lesion that already has an image keeps its number —
   * CreateReport has already assigned it one of its own — but one that does
   * not is renumbered from this base, since nothing downstream can disagree
   * about a finding CreateReport has never heard of (see `applyFindingNumber`
   * for why this matters: CreateReport#141's auto-created Finding 1 can
   * exist before this arrives). If the study has not started yet, the
   * number is queued and applied once it does — `studyInstanceUid` is a
   * case's, decided by CreateReport, so it is never the same race as the
   * chip being used before OHIF reports its study.
   */
  setBaseFindingNumber: (studyInstanceUid: string, nextFindingNumber: number) => void;
  /**
   * Points the store at a study.
   *
   * A study seen for the first time starts on Finding 1 — the radiologist
   * almost always begins with a finding, and starting on Overview cost one
   * chip interaction per study at the moment they wanted to capture
   * (CreateReport#141). Overview is still there, created the moment it is
   * chosen, for a scout or whole-study view.
   *
   * A study seen before is *restored*, with its findings and its selection
   * intact, because the radiologist may simply have clicked into the other
   * viewport of a comparison and expects to come back to their work
   * (CreateReport#129).
   *
   * Being told the study for the first time only adopts it: whatever was
   * already picked from the chip survives.
   */
  startStudy: (studyInstanceUid: string) => void;
  /** Drops every finding, of every study. */
  resetSession: () => void;
}

/**
 * Finding ids must be unique across viewer *sessions*, not just within one.
 *
 * CreateReport maps `finding.id` onto its own findings per case
 * (`resolveViewerFinding`), and has no way to tell one viewer session from the
 * next. A running counter restarted at `f-1` on every page load, so after a
 * reload the first new finding reused an id the case already knew and its
 * capture was filed under the *previous* session's finding — silently, with
 * the chip and the toast both naming the one the radiologist had just asked
 * for.
 *
 * `crypto.randomUUID` needs a secure context and is absent under jsdom, so the
 * two weaker sources are there to be used, not as decoration.
 */
const randomId = (): string => {
  const webCrypto = globalThis.crypto;

  if (typeof webCrypto?.randomUUID === 'function') {
    return webCrypto.randomUUID();
  }

  if (typeof webCrypto?.getRandomValues === 'function') {
    const bytes = webCrypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
};

const nextId = (): string => `f-${randomId()}`;

const OVERVIEW_INDEX = 0;

/**
 * Where findings live before anything has said which study is on screen.
 *
 * The chip can be used that early, and the session is moved under the real uid
 * the moment one arrives, so nothing the radiologist picked is lost.
 */
const PENDING_STUDY = '';

const EMPTY_SESSION: StudySession = { findings: [], activeFindingId: null, nextLesionNumber: 1 };

/**
 * How long an image captured here counts as on its way to CreateReport
 * (CreateReport#364): a `CR_IMAGES` sent before it was stored does not list
 * it, and must not make a second press of R send it twice. CreateReport
 * stores every image it has received before it sends `CR_IMAGES`, so this
 * covers only an image still between the windows: short, so an image deleted
 * right after its capture can be sent again.
 */
export const IN_FLIGHT_MS = 1_500;
/** When each image was registered, by `${findingId} ${imageKey}`. */
const registeredAt = new Map<string, number>();
/**
 * What was drawn on each image when it was last sent, by the same key (CreateReport#461). Kept apart from
 * `imageKeys`, which `CR_IMAGES` replaces with slices alone. An image this session did not send counts as
 * one with nothing drawn: after a reload of the viewer nothing is drawn on it here either.
 */
const drawnWhenSent = new Map<string, string>();

/**
 * Applies a finding number CreateReport sent (CreateReport#140) to a
 * session, renumbering whichever lesions have not been captured yet.
 *
 * Those are the only ones safe to touch: CreateReport has never heard of
 * them, so nothing downstream can disagree about their number. A lesion
 * that already has an image has already reached CreateReport, which
 * assigned *it* a number of its own via `createLesion` the moment that
 * image arrived — moving it here would just be wrong a different way.
 * This closes a real race, not an edge case: CreateReport#141 creates
 * Finding 1 the instant a study opens, which can beat CR_HELLO's second
 * message here (Igor, CreateReport/Viewers#7 review).
 *
 * Order is preserved among the renumbered ones — `findings` is append-only,
 * so array order already is creation order.
 */
const applyFindingNumber = (session: StudySession, base: number): StudySession => {
  let next = base;
  const findings = session.findings.map(f => {
    // Captured or dictated for: CreateReport knows it, with a number of its own.
    if (f.kind !== 'lesion' || f.imageCount > 0 || f.noted || f.known) {
      return f;
    }
    const renumbered = { ...f, index: next };
    next += 1;
    return renumbered;
  });
  return { ...session, findings, nextLesionNumber: next };
};

/** The key whose session the mirrored `findings` / `activeFindingId` show. */
const activeKey = (state: CreateReportFindingsState): string =>
  state.studyInstanceUid ?? PENDING_STUDY;

const sessionOf = (state: CreateReportFindingsState, key: string): StudySession =>
  state.byStudy[key] ?? EMPTY_SESSION;

/**
 * Writes a session back and re-derives the mirrors.
 *
 * Every mutation goes through here, so `findings` and `activeFindingId` cannot
 * drift from the session they are supposed to reflect.
 */
const commit = (
  state: CreateReportFindingsState,
  key: string,
  session: StudySession
): Partial<CreateReportFindingsState> => {
  const byStudy = { ...state.byStudy, [key]: session };
  const visible = key === activeKey(state) ? session : sessionOf(state, activeKey(state));
  return { byStudy, findings: visible.findings, activeFindingId: visible.activeFindingId };
};

export const useCreateReportFindingsStore = create<CreateReportFindingsState>()(
  devtools(
    (set, get) => ({
      byStudy: {},
      pendingBaseNumbers: {},
      findings: [],
      activeFindingId: null,
      studyInstanceUid: null,

      createLesion: (label?: string) => {
        const state = get();
        const key = activeKey(state);
        const session = sessionOf(state, key);
        // Numbered within its own study, continuing from the case's own
        // count rather than always 1 (CreateReport#140): the prior's
        // findings are not the current study's, so each starts at its own
        // base.
        const finding: Finding = {
          id: nextId(),
          index: session.nextLesionNumber,
          kind: 'lesion' as FindingKind,
          imageCount: 0,
          imageKeys: [],
          ...(label === undefined ? {} : { label }),
        };

        set(
          current =>
            commit(current, key, {
              ...sessionOf(current, key),
              findings: [...sessionOf(current, key).findings, finding],
              activeFindingId: finding.id,
              nextLesionNumber: sessionOf(current, key).nextLesionNumber + 1,
            }),
          false,
          'createReportFindings/createLesion'
        );

        return finding;
      },

      ensureOverview: () => {
        const state = get();
        const key = activeKey(state);
        const existing = sessionOf(state, key).findings.find(f => f.kind === 'overview');
        if (existing) {
          return existing;
        }

        const finding: Finding = {
          id: nextId(),
          index: OVERVIEW_INDEX,
          kind: 'overview' as FindingKind,
          imageCount: 0,
          imageKeys: [],
        };

        set(
          current =>
            commit(current, key, {
              ...sessionOf(current, key),
              findings: [...sessionOf(current, key).findings, finding],
            }),
          false,
          'createReportFindings/ensureOverview'
        );

        return finding;
      },

      ensureFirstFinding: () => {
        const state = get();
        const key = activeKey(state);
        const existing = sessionOf(state, key).findings.find(f => f.kind === 'lesion');
        return existing ?? get().createLesion();
      },

      setActiveFinding: (id: string) => {
        const state = get();
        const key = activeKey(state);
        if (!sessionOf(state, key).findings.some(f => f.id === id)) {
          return;
        }
        set(
          current => commit(current, key, { ...sessionOf(current, key), activeFindingId: id }),
          false,
          'createReportFindings/setActiveFinding'
        );
      },

      registerImage: (id: string, imageKey?: string, studyInstanceUid?: string, drawn = '') => {
        const key = studyInstanceUid ?? activeKey(get());
        if (imageKey) {
          registeredAt.set(`${id} ${imageKey}`, Date.now());
          drawnWhenSent.set(`${id} ${imageKey}`, drawn);
        }
        set(
          current =>
            commit(current, key, {
              ...sessionOf(current, key),
              findings: sessionOf(current, key).findings.map(f =>
                f.id === id
                  ? {
                      ...f,
                      imageCount: f.imageCount + 1,
                      imageKeys: imageKey ? [...f.imageKeys, imageKey] : f.imageKeys,
                      known: true,
                    }
                  : f
              ),
            }),
          false,
          'createReportFindings/registerImage'
        );
      },

      registerNote: (studyInstanceUid: string, id: string) => {
        // A study this session has no findings for has no finding with this id.
        if (!(studyInstanceUid in get().byStudy)) {
          return;
        }
        const key = studyInstanceUid;
        set(
          current =>
            commit(current, key, {
              ...sessionOf(current, key),
              findings: sessionOf(current, key).findings.map(f =>
                f.id === id ? { ...f, noted: true } : f
              ),
            }),
          false,
          'createReportFindings/registerNote'
        );
      },

      hasImage: (id: string, imageKey: string, studyInstanceUid?: string, drawn = '') => {
        const state = get();
        const finding = sessionOf(state, studyInstanceUid ?? activeKey(state)).findings.find(
          f => f.id === id
        );
        return (
          !!finding &&
          finding.imageKeys.includes(imageKey) &&
          (drawnWhenSent.get(`${id} ${imageKey}`) ?? '') === drawn
        );
      },

      hasImageSince: (id, imageKey, studyInstanceUid, since) => {
        const state = get();
        const finding = sessionOf(state, studyInstanceUid ?? activeKey(state)).findings.find(
          f => f.id === id
        );
        return (
          !!finding?.imageKeys.includes(imageKey) &&
          (registeredAt.get(`${id} ${imageKey}`) ?? -Infinity) >= since
        );
      },

      applyCreateReportImages: (studyInstanceUid, listed, overview) => {
        // A study this session has no findings for has nothing to correct.
        if (!(studyInstanceUid in get().byStudy)) {
          return;
        }
        const now = Date.now();
        const inFlight = (f: Finding, imageKey: string) =>
          now - (registeredAt.get(`${f.id} ${imageKey}`) ?? -Infinity) < IN_FLIGHT_MS;
        set(
          current =>
            commit(current, studyInstanceUid, {
              ...sessionOf(current, studyInstanceUid),
              findings: sessionOf(current, studyInstanceUid).findings.map(f => {
                const there = f.kind === 'overview' ? overview : (listed[f.id] ?? []);
                const keys = [
                  ...there,
                  ...f.imageKeys.filter(k => !there.includes(k) && inFlight(f, k)),
                ];
                return {
                  ...f,
                  imageKeys: keys,
                  imageCount: keys.length,
                  known: f.known || f.imageCount > 0 || f.id in listed,
                };
              }),
            }),
          false,
          'createReportFindings/applyCreateReportImages'
        );
      },

      setBaseFindingNumber: (studyInstanceUid: string, nextFindingNumber: number) => {
        const state = get();
        if (!state.byStudy[studyInstanceUid]) {
          // The study has not started yet — queue it for startStudy to pick
          // up, the same way a pre-study chip pick is queued under
          // PENDING_STUDY, just addressed by uid instead of by session.
          set(
            current => ({
              pendingBaseNumbers: {
                ...current.pendingBaseNumbers,
                [studyInstanceUid]: nextFindingNumber,
              },
            }),
            false,
            'createReportFindings/queueBaseFindingNumber'
          );
          return;
        }

        set(
          current =>
            commit(
              current,
              studyInstanceUid,
              applyFindingNumber(sessionOf(current, studyInstanceUid), nextFindingNumber)
            ),
          false,
          'createReportFindings/setBaseFindingNumber'
        );
      },

      startStudy: (studyInstanceUid: string) => {
        const current = get().studyInstanceUid;
        if (current === studyInstanceUid) {
          return;
        }

        // Holding no study yet is not the same as holding a different one. The
        // chip can be used before anything tells the store which study is on
        // screen, and discarding the finding the radiologist just picked — then
        // filing their capture under Overview — is the wrong way to learn it.
        // The pending session simply moves under the uid it turned out to be.
        if (current === null) {
          set(
            state => {
              const pending = sessionOf(state, PENDING_STUDY);
              const { [PENDING_STUDY]: _moved, ...rest } = state.byStudy;
              // A base number for this exact uid (CreateReport#140) may have
              // arrived before OHIF reported it — the pending chip session,
              // by contrast, never carries one: nothing addresses it by uid.
              const { [studyInstanceUid]: queuedBase, ...remainingPending } =
                state.pendingBaseNumbers;
              const adopted: StudySession =
                queuedBase === undefined ? pending : applyFindingNumber(pending, queuedBase);
              return {
                byStudy: { ...rest, [studyInstanceUid]: adopted },
                pendingBaseNumbers: remainingPending,
                studyInstanceUid,
                findings: adopted.findings,
                activeFindingId: adopted.activeFindingId,
              };
            },
            false,
            'createReportFindings/adoptStudy'
          );
          // Whatever was picked from the chip before the study was known
          // stays picked; this only guarantees there is something to pick.
          const first = get().ensureFirstFinding();
          if (get().activeFindingId === null) {
            get().setActiveFinding(first.id);
          }
          return;
        }

        // Another study became active. Its findings are restored if it has
        // been seen; otherwise it starts on Finding 1. Either way the
        // study being left keeps everything — clicking into the prior of a
        // comparison must not cost the radiologist the current study's work.
        const seen = get().byStudy[studyInstanceUid];
        set(
          state => {
            const { [studyInstanceUid]: queuedBase, ...remainingPending } =
              state.pendingBaseNumbers;
            const fresh: StudySession = { ...EMPTY_SESSION, nextLesionNumber: queuedBase ?? 1 };
            const session = seen ?? fresh;
            return {
              studyInstanceUid,
              findings: session.findings,
              activeFindingId: session.activeFindingId,
              byStudy: seen ? state.byStudy : { ...state.byStudy, [studyInstanceUid]: session },
              pendingBaseNumbers: remainingPending,
            };
          },
          false,
          seen ? 'createReportFindings/resumeStudy' : 'createReportFindings/startStudy'
        );

        if (!seen) {
          get().setActiveFinding(get().ensureFirstFinding().id);
        }
      },

      resetSession: () => {
        registeredAt.clear();
        drawnWhenSent.clear();
        set(
          {
            byStudy: {},
            pendingBaseNumbers: {},
            findings: [],
            activeFindingId: null,
            studyInstanceUid: null,
          },
          false,
          'createReportFindings/resetSession'
        );
      },
    }),
    { name: 'CreateReportFindingsStore', enabled: DEBUG_STORE }
  )
);
