import * as pdfjsLib from 'pdfjs-dist';

if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('assets/pdf.worker.min.mjs');
}

const MAX_PDF_BYTES = 25 * 1024 * 1024;
export const MAX_PDF_PAGES = 50;
export const MAX_EXTRACTED_CHARS = 250_000;
export const MAX_PAGE_TEXT_ITEMS = 50_000;

const PDF_MAGIC_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // "%PDF-"
const PDF_HEADER_SCAN_BYTES = 1024;

function hasPdfMagicSignature(bytes: Uint8Array): boolean {
  const scanLen = Math.min(bytes.byteLength, PDF_HEADER_SCAN_BYTES);
  const limit = scanLen - PDF_MAGIC_BYTES.length;
  for (let i = 0; i <= limit; i += 1) {
    let matched = true;
    for (let j = 0; j < PDF_MAGIC_BYTES.length; j += 1) {
      if (bytes[i + j] !== PDF_MAGIC_BYTES[j]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return true;
    }
  }
  return false;
}

async function readHeaderBytes(file: File): Promise<Uint8Array> {
  if (typeof file.slice === 'function') {
    const headerBlob = file.slice(0, PDF_HEADER_SCAN_BYTES);
    if (typeof headerBlob.arrayBuffer === 'function') {
      return new Uint8Array(await headerBlob.arrayBuffer());
    }
  }
  const fullBuffer = await file.arrayBuffer();
  return new Uint8Array(fullBuffer, 0, Math.min(fullBuffer.byteLength, PDF_HEADER_SCAN_BYTES));
}

interface PdfTextItemLike {
  str: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
}

function isPdfTextItem(item: unknown): item is PdfTextItemLike {
  return (
    typeof item === 'object' &&
    item !== null &&
    'str' in item &&
    typeof (item as { str: unknown }).str === 'string'
  );
}

export function validatePdfFile(file: File): void {
  if (!file) {
    throw new Error('No PDF file was provided.');
  }
  if (file.size === 0) {
    throw new Error('The selected PDF file is empty.');
  }
  if (file.size > MAX_PDF_BYTES) {
    throw new Error('PDF file is too large (maximum supported size is 25 MB).');
  }

  const lowerName = file.name.toLowerCase();
  const hasPdfExtension = lowerName.endsWith('.pdf');
  const mime = file.type.toLowerCase();
  const hasPdfMime = mime === 'application/pdf' || mime === 'application/x-pdf';

  if (mime && !hasPdfMime && !hasPdfExtension) {
    throw new Error('Please upload a valid PDF file (.pdf).');
  }
  if (!mime && !hasPdfExtension) {
    throw new Error('Please upload a valid PDF file (.pdf).');
  }
}

export function joinPageItems(items: unknown[]): string {
  const parts: string[] = [];
  let lastY: number | null = null;
  let lastEndX: number | null = null;
  let pendingEOL = false;

  const itemLimit = Math.min(items.length, MAX_PAGE_TEXT_ITEMS);
  for (let i = 0; i < itemLimit; i += 1) {
    const rawItem = items[i];
    if (!isPdfTextItem(rawItem)) {
      continue;
    }

    const str = rawItem.str;
    const transform = Array.isArray(rawItem.transform) ? rawItem.transform : undefined;
    const currentX = transform && typeof transform[4] === 'number' ? transform[4] : null;
    const currentY = transform && typeof transform[5] === 'number' ? transform[5] : null;
    const width = typeof rawItem.width === 'number' ? rawItem.width : null;

    const lineChangedByY =
      lastY !== null && currentY !== null && Math.abs(currentY - lastY) > 3;

    if ((pendingEOL || lineChangedByY) && parts.length > 0) {
      if (parts[parts.length - 1] !== '\n') {
        parts.push('\n');
      }
      lastEndX = null;
    }

    if (str.length > 0) {
      const prevChunk = parts[parts.length - 1] ?? '';
      const needsSpaceCheck =
        parts.length > 0 &&
        prevChunk !== '\n' &&
        !/\s$/.test(prevChunk) &&
        !/^\s/.test(str);

      if (needsSpaceCheck) {
        if (currentX !== null && lastEndX !== null) {
          if (currentX - lastEndX > 1.5) {
            parts.push(' ');
          }
        } else {
          parts.push(' ');
        }
      }

      parts.push(str);

      if (currentX !== null && width !== null) {
        lastEndX = currentX + width;
      } else {
        lastEndX = null;
      }
    }

    if (currentY !== null) {
      lastY = currentY;
    }
    pendingEOL = Boolean(rawItem.hasEOL);
  }

  return parts.join('');
}

function normalizeExtractedText(pages: string[]): string {
  return pages
    .map((page) =>
      page
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim(),
    )
    .filter((page) => page.length > 0)
    .join('\n\n')
    .trim();
}

function toUserFriendlyPdfError(err: unknown): Error {
  if (err instanceof Error) {
    const name = err.name ?? '';
    const msg = err.message ?? '';

    if (
      msg.includes('No selectable text found') ||
      msg.includes('Please upload a valid PDF') ||
      msg.includes('PDF file is') ||
      msg.includes('PDF has too many pages') ||
      msg.includes('PDF contains too much text') ||
      msg.includes('Could not parse this PDF')
    ) {
      return err;
    }

    if (name === 'PasswordException' || /password|encrypted/i.test(msg)) {
      return new Error(
        'This PDF is encrypted or password-protected. Please upload an unlocked PDF or paste your CV text manually.',
      );
    }

    if (
      name === 'InvalidPDFException' ||
      name === 'FormatError' ||
      name === 'MissingPDFException' ||
      /invalid pdf|corrupt|formaterror|bad pdf/i.test(msg)
    ) {
      return new Error(
        'Could not parse this PDF file. It appears to be corrupted or is not a valid PDF document.',
      );
    }

    return new Error(
      'Failed to extract text from PDF. Please try another file or paste your CV text manually.',
    );
  }

  return new Error('Failed to extract text from PDF due to an unexpected error.');
}

/**
 * Extracts selectable text from a local PDF file using pdfjs-dist without external network calls.
 */
export async function extractTextFromPdf(file: File): Promise<string> {
  validatePdfFile(file);

  let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
  let pdf: pdfjsLib.PDFDocumentProxy | null = null;
  try {
    const headerBytes = await readHeaderBytes(file);
    if (!hasPdfMagicSignature(headerBytes)) {
      throw new Error(
        'Could not parse this PDF file. It appears to be corrupted or is not a valid PDF document.',
      );
    }

    const buffer = await file.arrayBuffer();
    const data = new Uint8Array(buffer);
    loadingTask = pdfjsLib.getDocument({
      data,
      isEvalSupported: false,
      disableFontFace: true,
      useWorkerFetch: false,
      disableAutoFetch: true,
      enableXfa: false,
      disableRange: true,
      disableStream: true,
    });
    pdf = await loadingTask.promise;

    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new Error(
        `PDF has too many pages (maximum supported is ${MAX_PDF_PAGES} pages). Please upload a shorter resume PDF.`,
      );
    }

    let totalChars = 0;
    const pageTexts: string[] = [];
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
      const page = await pdf.getPage(pageNum);
      try {
        const textContent = await page.getTextContent();
        const pageText = joinPageItems(textContent.items);
        totalChars += pageText.length;
        if (totalChars > MAX_EXTRACTED_CHARS) {
          throw new Error(
            'PDF contains too much text to process safely. Please upload a shorter resume PDF.',
          );
        }
        pageTexts.push(pageText);
      } finally {
        page.cleanup();
      }
    }

    const extracted = normalizeExtractedText(pageTexts);
    if (!extracted) {
      throw new Error(
        'No selectable text found in this PDF. It may be a scanned image PDF—please paste your CV text manually.',
      );
    }

    return extracted;
  } catch (err) {
    throw toUserFriendlyPdfError(err);
  } finally {
    if (pdf) {
      await pdf.destroy().catch(() => undefined);
    }
    if (loadingTask) {
      await loadingTask.destroy().catch(() => undefined);
    }
  }
}
