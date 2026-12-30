import { drawnOnSlice } from './drawnOnSlice';

const line = (more = {}) => ({
  uid: 'm1',
  SOPInstanceUID: 'sop-1',
  frameNumber: 1,
  label: '',
  points: [
    [0, 0, 5],
    [31.5, 0, 5],
  ],
  ...more,
});

describe('drawnOnSlice (CreateReport#461)', () => {
  const drawn = drawnOnSlice([line()], 'sop-1');

  it('is empty for a slice nothing visible is drawn on', () => {
    expect(drawnOnSlice([], 'sop-1')).toBe('');
    expect(drawnOnSlice([line({ SOPInstanceUID: 'sop-2' })], 'sop-1')).toBe('');
    expect(drawnOnSlice([line({ frameNumber: 2 })], 'sop-1')).toBe('');
    expect(drawnOnSlice([line({ isVisible: false })], 'sop-1')).toBe('');
  });

  it('changes when a measurement is added, moved, renamed or removed', () => {
    const others = [
      drawnOnSlice([line(), line({ uid: 'm2' })], 'sop-1'),
      drawnOnSlice(
        [
          line({
            points: [
              [0, 0, 5],
              [20, 0, 5],
            ],
          }),
        ],
        'sop-1'
      ),
      drawnOnSlice([line({ label: 'Haemorrhage' })], 'sop-1'),
      '',
    ];
    others.forEach(other => expect(other).not.toBe(drawn));
  });

  it('stays the same for the same drawing, in any order, and whatever its value reads', () => {
    const two = [line(), line({ uid: 'm2' })];
    expect(drawnOnSlice(two, 'sop-1')).toBe(drawnOnSlice([...two].reverse(), 'sop-1'));
    const points = [new Float32Array([0, 0, 5]), new Float32Array([31.5, 0, 5])];
    expect(drawnOnSlice([line({ points, displayText: ['31.5 mm'] })], 'sop-1')).toBe(drawn);
    // Most files have one frame and name none.
    expect(drawnOnSlice([line({ frameNumber: undefined })], 'sop-1', undefined)).toBe(drawn);
  });

  it('takes the frame from the image, as the capture does', () => {
    const cine = line({ referencedImageId: 'wadors:/series/1/instances/sop-1/frames/5' });
    expect(drawnOnSlice([cine], 'sop-1', 5)).toBe(drawn);
    expect(drawnOnSlice([cine], 'sop-1', 1)).toBe('');
  });
});
