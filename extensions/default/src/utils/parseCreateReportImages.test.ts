import { parseCreateReportImages } from './buildCreateReportMessage';

describe('parseCreateReportImages (CreateReport#364)', () => {
  it('reads a well-formed CR_IMAGES', () => {
    expect(
      parseCreateReportImages({
        type: 'CR_IMAGES',
        studyInstanceUid: '1.2.3',
        findings: { 'f-1': ['a#1'] },
        overview: [],
      })
    ).toEqual({ studyInstanceUid: '1.2.3', findings: { 'f-1': ['a#1'] }, overview: [] });
  });

  it.each([
    ['another type', { type: 'CR_HELLO', studyInstanceUid: '1', findings: {}, overview: [] }],
    ['no study', { type: 'CR_IMAGES', findings: {}, overview: [] }],
    ['findings not an object', { type: 'CR_IMAGES', studyInstanceUid: '1', findings: [], overview: [] }],
    ['a key that is not a string', { type: 'CR_IMAGES', studyInstanceUid: '1', findings: { f: [1] }, overview: [] }],
    ['no overview list', { type: 'CR_IMAGES', studyInstanceUid: '1', findings: {} }],
    ['nothing', null],
  ])('refuses %s', (_, message) => {
    expect(parseCreateReportImages(message)).toBeNull();
  });
});
