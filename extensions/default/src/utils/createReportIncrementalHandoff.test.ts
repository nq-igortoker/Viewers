/**
 * CR_HELLO finding-numbering wiring (CreateReport#140).
 *
 * `initAppHandshake` has module-level mutable state and is idempotent per
 * module instance, so each test gets a fresh module registry — the same
 * pattern `useCreateReportFindingsStore.test.ts` uses for "across sessions"
 * tests — and asserts against the store instance that same registry wired up,
 * not the one this file's top-level import would give it.
 */

const ALLOWED_ORIGIN = 'https://app.create-report.com';

type HandoffModule = typeof import('./createReportIncrementalHandoff');
type StoreModule = typeof import('../stores/useCreateReportFindingsStore');

function freshHandshake(): {
  initAppHandshake: HandoffModule['initAppHandshake'];
  store: StoreModule['useCreateReportFindingsStore'];
} {
  let handoff: HandoffModule;
  let storeModule: StoreModule;
  jest.isolateModules(() => {
    handoff = jest.requireActual('./createReportIncrementalHandoff');
    storeModule = jest.requireActual('../stores/useCreateReportFindingsStore');
  });
  return {
    initAppHandshake: handoff!.initAppHandshake,
    store: storeModule!.useCreateReportFindingsStore,
  };
}

function sendHello(data: Record<string, unknown>, origin: string = ALLOWED_ORIGIN): void {
  const event = new MessageEvent('message', { data, origin });
  Object.defineProperty(event, 'source', { value: { postMessage: jest.fn() } });
  window.dispatchEvent(event);
}

beforeEach(() => {
  Object.defineProperty(window, 'opener', {
    value: { postMessage: jest.fn() },
    configurable: true,
    writable: true,
  });
});

describe('initAppHandshake — finding numbering (CreateReport#140)', () => {
  it('sets the base finding number for the study CR_HELLO names', () => {
    const { initAppHandshake, store } = freshHandshake();
    initAppHandshake([ALLOWED_ORIGIN]);

    sendHello({ type: 'CR_HELLO', studyInstanceUid: '1.2.3', nextFindingNumber: 4 });
    store.getState().startStudy('1.2.3');

    expect(store.getState().findings[0].index).toBe(4);
  });

  it('leaves numbering untouched when CR_HELLO carries no finding-number fields', () => {
    const { initAppHandshake, store } = freshHandshake();
    initAppHandshake([ALLOWED_ORIGIN]);

    sendHello({ type: 'CR_HELLO' });
    store.getState().startStudy('9.9.9');

    expect(store.getState().findings[0].index).toBe(1);
  });

  it('ignores a zero or non-integer nextFindingNumber', () => {
    const { initAppHandshake, store } = freshHandshake();
    initAppHandshake([ALLOWED_ORIGIN]);

    sendHello({ type: 'CR_HELLO', studyInstanceUid: '5.5.5', nextFindingNumber: 0 });
    sendHello({ type: 'CR_HELLO', studyInstanceUid: '5.5.5', nextFindingNumber: 1.5 });
    store.getState().startStudy('5.5.5');

    expect(store.getState().findings[0].index).toBe(1);
  });

  it('does not apply a finding number from an origin outside the allow-list', () => {
    const { initAppHandshake, store } = freshHandshake();
    initAppHandshake([ALLOWED_ORIGIN]);

    sendHello(
      { type: 'CR_HELLO', studyInstanceUid: '6.6.6', nextFindingNumber: 9 },
      'https://evil.example'
    );
    store.getState().startStudy('6.6.6');

    expect(store.getState().findings[0].index).toBe(1);
  });
});

describe('initAppHandshake — notes (CreateReport#182/#183)', () => {
  function freshNotes() {
    let handoff: HandoffModule;
    jest.isolateModules(() => {
      handoff = jest.requireActual('./createReportIncrementalHandoff');
    });
    return handoff!;
  }
  /** A CR_HELLO from a window that stays open, as the app's would. */
  function hello(
    data: Record<string, unknown>,
    source: { postMessage: jest.Mock; closed: boolean }
  ) {
    const event = new MessageEvent('message', {
      data: { type: 'CR_HELLO', ...data },
      origin: ALLOWED_ORIGIN,
    });
    Object.defineProperty(event, 'source', { value: source });
    window.dispatchEvent(event);
  }

  it('a window that says notes: true can take a dictation', () => {
    const h = freshNotes();
    h.initAppHandshake([ALLOWED_ORIGIN]);
    expect(h.canDictate()).toBe(false);
    expect(h.appRefusesNotes()).toBe(false); // nobody answered yet: greyed, not hidden
    hello({ notes: true }, { postMessage: jest.fn(), closed: false });
    expect(h.hasNotesConnection()).toBe(true);
    expect(h.canDictate()).toBe(true);
    expect(h.appRefusesNotes()).toBe(false);
  });

  it('a window that does not say so (an older app) leaves the mic hidden', () => {
    const h = freshNotes();
    h.initAppHandshake([ALLOWED_ORIGIN]);
    hello({}, { postMessage: jest.fn(), closed: false });
    expect(h.hasAppConnection()).toBe(true);
    expect(h.hasNotesConnection()).toBe(false);
    expect(h.appRefusesNotes()).toBe(true);
    expect(h.canDictate()).toBe(false);
  });

  it('once a window took notes, a recording may still be made after it went away', () => {
    const h = freshNotes();
    h.initAppHandshake([ALLOWED_ORIGIN]);
    const app = { postMessage: jest.fn(), closed: false };
    hello({ notes: true }, app);
    app.closed = true;
    expect(h.hasNotesConnection()).toBe(false);
    expect(h.canDictate()).toBe(true);
  });

  it('a window that took notes and then says it does not (rolled back) greys the mic', () => {
    const h = freshNotes();
    h.initAppHandshake([ALLOWED_ORIGIN]);
    const app = { postMessage: jest.fn(), closed: false };
    hello({ notes: true }, app);
    hello({}, app);
    expect(h.canDictate()).toBe(false);
    expect(h.appRefusesNotes()).toBe(false); // took notes once: greyed, not hidden
  });

  it('reconnecting to a window that is still there waits for a fresh CR_HELLO', async () => {
    jest.useFakeTimers();
    const h = freshNotes();
    h.initAppHandshake([ALLOWED_ORIGIN]);
    const app = { postMessage: jest.fn(), closed: false };
    hello({ notes: true }, app);
    let done: boolean | null = null;
    void h.reconnectToApp('https://unused.example').then(value => (done = value));
    expect(app.postMessage).toHaveBeenCalledWith({ type: 'CR_VIEWER_READY' }, '*');
    jest.advanceTimersByTime(2000);
    await Promise.resolve();
    expect(done).toBeNull(); // connected, but no fresh answer yet
    hello({ notes: true }, app);
    jest.advanceTimersByTime(700);
    await Promise.resolve();
    expect(done).toBe(true);
    jest.useRealTimers();
  });

  it('a fresh CR_HELLO without notes ends the reconnect at once', async () => {
    jest.useFakeTimers();
    const h = freshNotes();
    h.initAppHandshake([ALLOWED_ORIGIN]);
    const app = { postMessage: jest.fn(), closed: false };
    hello({ notes: true }, app);
    let done: boolean | null = null;
    void h.reconnectToApp('https://unused.example').then(value => (done = value));
    hello({}, app);
    jest.advanceTimersByTime(700);
    await Promise.resolve();
    expect(done).toBe(false);
    jest.useRealTimers();
  });
});

describe('after the app window reloaded or images were deleted there (CreateReport#364)', () => {
  function fresh() {
    let handoff: HandoffModule;
    let storeModule: StoreModule;
    jest.isolateModules(() => {
      handoff = jest.requireActual('./createReportIncrementalHandoff');
      storeModule = jest.requireActual('../stores/useCreateReportFindingsStore');
    });
    return { h: handoff!, store: storeModule!.useCreateReportFindingsStore };
  }
  function fromApp(
    data: Record<string, unknown>,
    source: { postMessage: jest.Mock; closed: boolean }
  ) {
    const event = new MessageEvent('message', { data, origin: ALLOWED_ORIGIN });
    Object.defineProperty(event, 'source', { value: source });
    window.dispatchEvent(event);
  }

  it('announces itself again when its window is used again', () => {
    const { h } = fresh();
    h.initAppHandshake([ALLOWED_ORIGIN]);
    const app = { postMessage: jest.fn(), closed: false };
    fromApp({ type: 'CR_HELLO', notes: true }, app);
    expect(app.postMessage).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('focus'));
    expect(app.postMessage).toHaveBeenCalledWith({ type: 'CR_VIEWER_READY' }, '*');
  });

  it('announces itself to the window that opened it while none has answered yet', () => {
    const { h } = fresh();
    h.initAppHandshake([ALLOWED_ORIGIN]);
    const opener = window.opener as unknown as { postMessage: jest.Mock };
    opener.postMessage.mockClear();
    window.dispatchEvent(new Event('focus'));
    expect(opener.postMessage).toHaveBeenCalledWith({ type: 'CR_VIEWER_READY' }, '*');
  });

  it('can send again after images were deleted, past the limit of sends', async () => {
    const { h, store } = fresh();
    h.initAppHandshake([ALLOWED_ORIGIN]);
    const app = { postMessage: jest.fn(), closed: false };
    fromApp({ type: 'CR_HELLO' }, app);
    store.getState().startStudy('1.2.3');
    const finding = store.getState().findings[0];
    const send = () =>
      h.sendViewportImage(
        'https://unused.example',
        {
          arrayBuffer: new ArrayBuffer(1),
          fileName: 'a.png',
          mimeType: 'image/png',
          dicomRef: { studyInstanceUid: '1.2.3' },
        } as never,
        'window'
      );
    for (let i = 0; i < h.getMaxImages(); i++) {
      expect((await send()).success).toBe(true);
    }
    expect((await send()).success).toBe(false);
    fromApp(
      {
        type: 'CR_IMAGES',
        studyInstanceUid: '1.2.3',
        findings: { [finding.id]: ['a#1', 'b#1'] },
        overview: [],
      },
      app
    );
    expect(h.getImageCount()).toBe(2);
    expect((await send()).success).toBe(true);
  });

  it('leaves the count alone for a study it is not sending', async () => {
    const { h, store } = fresh();
    h.initAppHandshake([ALLOWED_ORIGIN]);
    const app = { postMessage: jest.fn(), closed: false };
    fromApp({ type: 'CR_HELLO' }, app);
    store.getState().startStudy('1.2.3');
    await h.sendViewportImage(
      'https://unused.example',
      {
        arrayBuffer: new ArrayBuffer(1),
        fileName: 'a.png',
        mimeType: 'image/png',
        dicomRef: { studyInstanceUid: '1.2.3' },
      } as never,
      'window'
    );
    fromApp({ type: 'CR_IMAGES', studyInstanceUid: '9.9.9', findings: {}, overview: [] }, app);
    expect(h.getImageCount()).toBe(1);
  });
});

describe('use of the viewer keeps the app signed in (CreateReport#269)', () => {
  // An origin of its own: the modules of the tests above still listen on this window.
  const ONLY_HERE = 'https://only-here.example';

  it('tells the app at most once a minute, and only once it has answered', () => {
    jest.useFakeTimers();
    let handoff: HandoffModule;
    jest.isolateModules(() => {
      handoff = jest.requireActual('./createReportIncrementalHandoff');
    });
    handoff!.initAppHandshake([ONLY_HERE]);
    const app = { postMessage: jest.fn(), closed: false };
    window.dispatchEvent(new Event('wheel'));
    const event = new MessageEvent('message', {
      data: { type: 'CR_HELLO' },
      origin: ONLY_HERE,
    });
    Object.defineProperty(event, 'source', { value: app });
    window.dispatchEvent(event);
    const told = () => app.postMessage.mock.calls.filter(c => c[0].type === 'CR_VIEWER_ACTIVE');
    window.dispatchEvent(new Event('wheel'));
    window.dispatchEvent(new Event('pointerdown'));
    window.dispatchEvent(new Event('keydown'));
    expect(told()).toEqual([[{ type: 'CR_VIEWER_ACTIVE' }, ONLY_HERE]]);
    jest.advanceTimersByTime(61_000);
    window.dispatchEvent(new Event('wheel'));
    expect(told()).toHaveLength(2);
    jest.useRealTimers();
  });
});

describe('CR_SHOW_IMAGE — the slice of a key image (CreateReport#458)', () => {
  const ref = { studyInstanceUid: '1.2', seriesInstanceUid: '1.2.3', sopInstanceUid: '1.2.3.4' };
  const connected = (origin: string) => {
    let h: HandoffModule;
    jest.isolateModules(() => {
      h = jest.requireActual('./createReportIncrementalHandoff');
    });
    h!.initAppHandshake([origin]);
    const app = { postMessage: jest.fn(), closed: false };
    const send = (data: unknown, from = origin, source: unknown = app) => {
      const event = new MessageEvent('message', { data, origin: from });
      Object.defineProperty(event, 'source', { value: source });
      window.dispatchEvent(event);
    };
    send({ type: 'CR_HELLO' });
    const said = () =>
      app.postMessage.mock.calls.filter(c => c[0].type === 'CR_SHOW_RESULT').map(c => c[0].status);
    return { h: h!, send, said, app };
  };
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  it('answers at once when it can, and says that it is looking when it takes longer', async () => {
    const { h, send, said, app } = connected('https://show-1.example');
    const show = jest.fn(async () => 'other-study' as const);
    h.onShowImage(show);
    send({ type: 'CR_SHOW_IMAGE', requestId: 'r1', dicomRef: ref });
    await wait(10);
    expect(show).toHaveBeenCalledWith({ requestId: 'r1', ...ref, frameNumber: undefined });
    expect(said()).toEqual(['other-study']);
    expect(app.postMessage).toHaveBeenLastCalledWith(
      { type: 'CR_SHOW_RESULT', requestId: 'r1', status: 'other-study' },
      'https://show-1.example'
    );
    h.onShowImage(async () => {
      await wait(90);
      return 'shown';
    });
    send({ type: 'CR_SHOW_IMAGE', requestId: 'r2', dicomRef: ref });
    await wait(150);
    expect(said()).toEqual(['other-study', 'looking', 'shown']);
  });

  it('listens only to the window that said hello, and to a whole message', async () => {
    const { h, send, said } = connected('https://show-2.example');
    const show = jest.fn(async () => 'shown' as const);
    h.onShowImage(show);
    const message = { type: 'CR_SHOW_IMAGE', requestId: 'r', dicomRef: ref };
    send(message, 'https://evil.example');
    send(message, undefined, { postMessage: jest.fn() });
    send({ ...message, requestId: undefined });
    send({ ...message, dicomRef: { studyInstanceUid: '1.2' } });
    await wait(10);
    expect(show).not.toHaveBeenCalled();
    expect(said()).toEqual([]);
  });

  it('says not-found when showing it fails', async () => {
    const { h, send, said } = connected('https://show-3.example');
    h.onShowImage(async () => {
      throw new Error('no');
    });
    send({ type: 'CR_SHOW_IMAGE', requestId: 'r', dicomRef: ref });
    await wait(10);
    expect(said()).toEqual(['not-found']);
  });
});
