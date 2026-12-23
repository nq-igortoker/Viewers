import {
  captureForDictation,
  dropHeldCapture,
  registerDictationCapture,
  sendHeldCapture,
} from './dictationCapture';

describe('the slice a dictation is about (CreateReport#427)', () => {
  let send: jest.Mock;
  beforeEach(() => {
    dropHeldCapture();
    send = jest.fn();
    registerDictationCapture(() => Promise.resolve(send));
  });

  it('is sent only when the note is saved, and once', async () => {
    captureForDictation();
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
    await sendHeldCapture();
    await sendHeldCapture();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('is never sent once the dictation came to nothing', async () => {
    captureForDictation();
    dropHeldCapture();
    await sendHeldCapture();
    expect(send).not.toHaveBeenCalled();
  });

  it('belongs to the last dictation only', async () => {
    captureForDictation();
    const next = jest.fn();
    registerDictationCapture(() => Promise.resolve(next));
    captureForDictation();
    await sendHeldCapture();
    expect(send).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('may be nothing, or fail, without a word to the dictation', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    registerDictationCapture(() => Promise.resolve(null));
    captureForDictation();
    await expect(sendHeldCapture()).resolves.toBeUndefined();
    registerDictationCapture(() => Promise.reject(new Error('no viewport')));
    captureForDictation();
    await expect(sendHeldCapture()).resolves.toBeUndefined();
    warn.mockRestore();
  });
});
