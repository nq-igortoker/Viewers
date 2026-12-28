import { indexInStack, moveToPlane, showInstance } from './showInstance';

const instance = (n: number) => ({ SOPInstanceUID: `s${n}`, imageId: `wadors:/i/${n}/frames/1` });
const ref = { studyInstanceUid: 'st', seriesInstanceUid: 'se', sopInstanceUid: 's2' };

/** A viewer with one stack viewport on series `other`; series `se` can be hung there. */
const viewer = ({ study = 'st', series = 'se', hung = 'other', active = 'a' } = {}) => {
  const displaySets = [
    {
      displaySetInstanceUID: 'other',
      StudyInstanceUID: study,
      SeriesInstanceUID: 'x',
      instances: [],
    },
    {
      displaySetInstanceUID: 'ds',
      StudyInstanceUID: study,
      SeriesInstanceUID: series,
      instances: [instance(1), instance(2), instance(3)],
    },
  ];
  const viewports = new Map([['a', { displaySetInstanceUIDs: [hung] }]]);
  const viewport = {
    element: 'el',
    setImageIdIndex: jest.fn(),
    getImageIds: () =>
      displaySets
        .find(d => d.displaySetInstanceUID === viewports.get('a')!.displaySetInstanceUIDs[0])!
        .instances.map((i: { imageId: string }) => i.imageId),
  };
  const jumpToSlice = jest.fn();
  const setActiveViewportId = jest.fn();
  const run = jest.fn((_name, { viewportsToUpdate }) =>
    // The new series is there only a moment later.
    setTimeout(() => viewports.set('a', viewportsToUpdate[0]), 20)
  );
  const servicesManager = {
    services: {
      displaySetService: { getActiveDisplaySets: () => displaySets },
      viewportGridService: {
        getState: () => ({ viewports, activeViewportId: active, isHangingProtocolLayout: true }),
        setActiveViewportId,
      },
      hangingProtocolService: {
        getViewportsRequireUpdate: (viewportId: string, uid: string) => [
          { viewportId, displaySetInstanceUIDs: [uid] },
        ],
      },
      cornerstoneViewportService: { getCornerstoneViewport: () => viewport },
    },
  };
  return {
    deps: { servicesManager, commandsManager: { run }, jumpToSlice },
    jumpToSlice,
    run,
    setActiveViewportId,
  };
};

describe('showInstance (CreateReport#458)', () => {
  it('moves the viewport that already shows the series, and changes nothing else', async () => {
    const v = viewer({ hung: 'ds' });
    expect(await showInstance(v.deps, ref, 300)).toBe('shown');
    expect(v.jumpToSlice).toHaveBeenCalledWith('el', { imageIndex: 1 });
    expect(v.run).not.toHaveBeenCalled();
    expect(v.setActiveViewportId).toHaveBeenCalledWith('a');
  });

  it('hangs the series in the active viewport, and moves once it is there', async () => {
    const v = viewer();
    expect(await showInstance(v.deps, ref, 1000)).toBe('shown');
    expect(v.run).toHaveBeenCalledTimes(1);
    expect(v.jumpToSlice).toHaveBeenCalledWith('el', { imageIndex: 1 });
  });

  it('says when another study is open, or the study has no such slice', async () => {
    expect(await showInstance(viewer({ study: 'zz' }).deps, ref, 50)).toBe('other-study');
    const v = viewer({ hung: 'ds' });
    expect(await showInstance(v.deps, { ...ref, sopInstanceUid: 's9' }, 50)).toBe('not-found');
    expect(await showInstance(viewer({ series: 'zz' }).deps, ref, 50)).toBe('not-found');
    expect(v.jumpToSlice).not.toHaveBeenCalled();
  });
});

describe('indexInStack', () => {
  it('finds the frame of a multi-frame instance, and an instance whatever its address says', () => {
    const frames = [1, 2, 3].map(n => `wadors:/i/7/frames/${n}`);
    expect(indexInStack(frames, { imageId: 'wadors:/i/7/frames/1' }, 3)).toBe(2);
    expect(indexInStack(frames, { imageId: 'wadors:/i/7/frames/1' }, 9)).toBe(-1);
    expect(indexInStack(['wadors:/i/1', 'wadors:/i/2'], { imageId: 'wadors:/i/2' })).toBe(1);
    expect(indexInStack(frames, {})).toBe(-1);
  });
});

describe('moveToPlane', () => {
  const at = (viewPlaneNormal: number[]) => ({
    getCamera: () => ({ viewPlaneNormal, focalPoint: [5, 5, 10], position: [5, 5, 110] }),
    setCamera: jest.fn(),
    render: jest.fn(),
  });
  const axial = {
    ImagePositionPatient: ['0', '0', '42'],
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
  };

  it('moves along the normal onto the slice, and leaves another plane alone', () => {
    const viewport = at([0, 0, 1]);
    expect(moveToPlane(viewport, axial)).toBe(true);
    expect(viewport.setCamera).toHaveBeenCalledWith({
      focalPoint: [5, 5, 42],
      position: [5, 5, 142],
    });
    const sagittal = at([1, 0, 0]);
    expect(moveToPlane(sagittal, axial)).toBe(false);
    expect(sagittal.setCamera).not.toHaveBeenCalled();
  });
});
