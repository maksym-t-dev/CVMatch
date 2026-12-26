import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getDocumentMock } = vi.hoisted(() => ({
  getDocumentMock: vi.fn(),
}));

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: getDocumentMock,
}));

import {
  MAX_PDF_PAGES,
  extractTextFromPdf,
  joinPageItems,
  validatePdfFile,
} from './pdf-parser';

function createMockFile(name: string, content: string | Uint8Array, type = 'application/pdf'): File {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  const file = new File([ab], name, { type });
  if (typeof file.arrayBuffer !== 'function') {
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => ab,
    });
  }
  return file;
}

describe('pdf-parser', () => {
  beforeEach(() => {
    getDocumentMock.mockReset();
  });

  it('validates file presence, size, and PDF type/extension', () => {
    expect(() => validatePdfFile(createMockFile('empty.pdf', new Uint8Array(0)))).toThrow(/empty/i);
    expect(() =>
      validatePdfFile(createMockFile('notes.txt', 'hello', 'text/plain')),
    ).toThrow(/valid PDF/i);

    const oversized = createMockFile('big.pdf', new Uint8Array(10));
    Object.defineProperty(oversized, 'size', { value: 26 * 1024 * 1024 });
    expect(() => validatePdfFile(oversized)).toThrow(/too large/i);
  });

  it('joins PDF text items preserving line breaks and spaces', () => {
    const text = joinPageItems([
      { str: 'Jane', transform: [1, 0, 0, 1, 10, 700], width: 20 },
      { str: 'Doe', transform: [1, 0, 0, 1, 35, 700], width: 18, hasEOL: true },
      { str: 'TypeScript', transform: [1, 0, 0, 1, 10, 680], width: 50 },
    ]);
    expect(text).toBe('Jane Doe\nTypeScript');
  });

  it('passes MV3 CSP-safe flags to getDocument and destroys both pdf and loadingTask', async () => {
    const cleanupMock = vi.fn();
    const destroyPdfMock = vi.fn().mockResolvedValue(undefined);
    const destroyTaskMock = vi.fn().mockResolvedValue(undefined);

    getDocumentMock.mockReturnValue({
      promise: Promise.resolve({
        numPages: 1,
        getPage: vi.fn().mockResolvedValue({
          getTextContent: vi.fn().mockResolvedValue({
            items: [{ str: 'Senior React Developer', hasEOL: false }],
          }),
          cleanup: cleanupMock,
        }),
        destroy: destroyPdfMock,
      }),
      destroy: destroyTaskMock,
    });

    const text = await extractTextFromPdf(createMockFile('cv.pdf', '%PDF-1.4'));
    expect(text).toBe('Senior React Developer');

    const docArg = getDocumentMock.mock.calls[0][0];
    expect(docArg.isEvalSupported).toBe(false);
    expect(docArg.disableFontFace).toBe(true);
    expect(docArg.useWorkerFetch).toBe(false);
    expect(docArg.disableAutoFetch).toBe(true);
    expect(docArg.enableXfa).toBe(false);
    expect(docArg.disableRange).toBe(true);
    expect(docArg.disableStream).toBe(true);
    expect(cleanupMock).toHaveBeenCalledTimes(1);
    expect(destroyPdfMock).toHaveBeenCalledTimes(1);
    expect(destroyTaskMock).toHaveBeenCalledTimes(1);
  });

  it('destroys loadingTask on PasswordException and rejects scanned empty PDFs', async () => {
    const destroyTaskMock = vi.fn().mockResolvedValue(undefined);
    const pwdErr = new Error('Password required');
    pwdErr.name = 'PasswordException';

    getDocumentMock.mockReturnValueOnce({
      promise: Promise.reject(pwdErr),
      destroy: destroyTaskMock,
    });

    await expect(extractTextFromPdf(createMockFile('locked.pdf', '%PDF-1.4'))).rejects.toThrow(
      /encrypted or password-protected/i,
    );
    expect(destroyTaskMock).toHaveBeenCalledTimes(1);

    const destroyPdfMock = vi.fn().mockResolvedValue(undefined);
    const destroyTaskMock2 = vi.fn().mockResolvedValue(undefined);
    getDocumentMock.mockReturnValueOnce({
      promise: Promise.resolve({
        numPages: 1,
        getPage: vi.fn().mockResolvedValue({
          getTextContent: vi.fn().mockResolvedValue({ items: [{ str: '   ' }] }),
          cleanup: vi.fn(),
        }),
        destroy: destroyPdfMock,
      }),
      destroy: destroyTaskMock2,
    });

    await expect(extractTextFromPdf(createMockFile('scan.pdf', '%PDF-1.4'))).rejects.toThrow(
      /No selectable text found/i,
    );
    expect(destroyPdfMock).toHaveBeenCalledTimes(1);
    expect(destroyTaskMock2).toHaveBeenCalledTimes(1);
  });

  it('rejects files without %PDF- magic bytes before invoking getDocument', async () => {
    await expect(
      extractTextFromPdf(createMockFile('fake.pdf', 'not a real pdf document')),
    ).rejects.toThrow(/Could not parse this PDF file/i);
    expect(getDocumentMock).not.toHaveBeenCalled();
  });

  it('rejects PDFs exceeding MAX_PDF_PAGES and does not echo raw internal errors', async () => {
    const destroyPdfMock = vi.fn().mockResolvedValue(undefined);
    const destroyTaskMock = vi.fn().mockResolvedValue(undefined);
    getDocumentMock.mockReturnValueOnce({
      promise: Promise.resolve({
        numPages: MAX_PDF_PAGES + 1,
        getPage: vi.fn(),
        destroy: destroyPdfMock,
      }),
      destroy: destroyTaskMock,
    });

    await expect(extractTextFromPdf(createMockFile('huge.pdf', '%PDF-1.4'))).rejects.toThrow(
      /PDF has too many pages/i,
    );
    expect(destroyPdfMock).toHaveBeenCalledTimes(1);
    expect(destroyTaskMock).toHaveBeenCalledTimes(1);

    getDocumentMock.mockReturnValueOnce({
      promise: Promise.reject(new Error('Internal secret parser stack detail')),
      destroy: vi.fn().mockResolvedValue(undefined),
    });

    const err = await extractTextFromPdf(createMockFile('broken.pdf', '%PDF-1.4')).catch(
      (e: unknown) => e,
    );
    expect((err as Error).message).toBe(
      'Failed to extract text from PDF. Please try another file or paste your CV text manually.',
    );
    expect((err as Error).message).not.toContain('Internal secret parser stack detail');
  });
});
