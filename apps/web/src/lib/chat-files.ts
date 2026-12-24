import {
  chatFileLimits,
  chatFileNameProblem,
  chatTextProblem,
  type ChatFile,
} from "@af/core/api-contract";
import type { PDFPageProxy } from "pdfjs-dist";

class FileProblem extends Error {}

const tooLong = "Choose a shorter file (up to 48,000 characters).";
const unreadable = "Use UTF-8 text, a PDF, a Word document (.docx) or an image.";
const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

/** Claude's chat box attaches pastes from this size. Shorter ones stay in the message. */
const longPaste = 4096;

/** Return a long paste as plain text to attach, or nothing when it belongs in the message. */
export function longPasteText(pasted: string) {
  // Web pages and PDFs often carry invisible characters, which attachments reject.
  const text = pasted.replace(/\r\n?/g, "\n").replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Cs}]/gu, "");
  return new TextEncoder().encode(text).length >= longPaste ? text : undefined;
}

async function wordText(bytes: Uint8Array) {
  const { unzipSync } = await import("fflate");
  // Read the document body only. Never render HTML or follow relationships.
  const body = "word/document.xml";
  let found = false;
  const xml = unzipSync(bytes, {
    filter: ({ name, originalSize, size }) => {
      if (name !== body) return false;
      if (found || Math.max(originalSize, size) > 4 * 1024 * 1024)
        throw new FileProblem("Choose a smaller Word document.");
      found = true;
      return true;
    },
  })[body];
  if (!xml) throw new FileProblem("This Word document has no readable body.");
  const source = decode(xml);
  if (/<!DOCTYPE/i.test(source)) throw new FileProblem("Unsupported Word document.");
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.querySelector("parsererror")) throw new FileProblem("Could not read this Word document.");
  const bodyElement = doc.getElementsByTagNameNS("*", "body")[0];
  if (!bodyElement) throw new FileProblem("This Word document has no readable body.");
  let text = "";
  for (const element of bodyElement.getElementsByTagNameNS(bodyElement.namespaceURI, "*")) {
    if (element.localName === "t") text += element.textContent;
    if (element.localName === "tab") text += "\t";
    if (element.localName === "br" || (element.localName === "p" && text)) text += "\n";
    if (text.length > chatFileLimits.characters) throw new FileProblem(tooLong);
  }
  return text;
}

async function firstPagePreview(page: PDFPageProxy, signal: AbortSignal) {
  const canvas = document.createElement("canvas");
  const bounds = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: 1200 / Math.max(bounds.width, bounds.height) });
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const render = page.render({ canvas, viewport });
  const stop = () => render.cancel();
  signal.addEventListener("abort", stop, { once: true });
  try {
    await render.promise;
    signal.throwIfAborted();
    return imagePng(canvas, chatFileLimits.firstPageBase64);
  } finally {
    signal.removeEventListener("abort", stop);
    canvas.width = 0;
  }
}

async function pdfContent(bytes: Uint8Array, signal: AbortSignal) {
  const [pdf, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  signal.throwIfAborted();
  pdf.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdf.getDocument({
    data: bytes,
    useWorkerFetch: false,
    canvasMaxAreaInBytes: 16 * 1024 * 1024,
    useWasm: false,
  });
  const stop = () => void task.destroy();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const document = await task.promise;
    if (document.numPages > 100) throw new FileProblem("Choose a PDF with up to 100 pages.");
    let text = "";
    let firstPagePng: string | undefined;
    for (let n = 1; n <= document.numPages; n++) {
      signal.throwIfAborted();
      const page = await document.getPage(n);
      const { items } = await page.getTextContent();
      for (const item of items) {
        if ("str" in item) text += item.str + (item.hasEOL ? "\n" : " ");
        if (text.length > chatFileLimits.characters) throw new FileProblem(tooLong);
      }
      text += "\n";
      if (n === 1) {
        signal.throwIfAborted();
        try {
          firstPagePng = await firstPagePreview(page, signal);
        } catch {
          // A rendering failure should not prevent sharing readable text.
          signal.throwIfAborted();
        }
      }
      page.cleanup();
    }
    if (!text.trim()) throw new FileProblem("No text found. Attach scanned pages as images.");
    return { text: text.trim(), firstPagePng };
  } finally {
    signal.removeEventListener("abort", stop);
    if (!task.destroyed) await task.destroy();
  }
}

async function imageBitmap(file: File, heif: boolean, signal: AbortSignal) {
  try {
    return await createImageBitmap(file);
  } catch (error) {
    if (!heif) throw error;
    // Load the worker-based decoder only on browsers without native HEIC support.
    signal.throwIfAborted();
    const { heicTo } = await import("heic-to/csp");
    signal.throwIfAborted();
    return heicTo({ blob: file, type: "bitmap" });
  }
}

/** Re-encode only the visible pixels, dropping metadata and bounding model input. */
function imagePng(image: ImageBitmap | HTMLCanvasElement, maxBase64: number) {
  const { width, height } = image;
  const { edge, pixels } = chatFileLimits;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context || !width || !height) throw new FileProblem("Could not read this image.");
  let scale = Math.min(1, edge / Math.max(width, height), Math.sqrt(pixels / (width * height)));
  for (;;) {
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL("image/png").split(",")[1];
    if (!png) throw new FileProblem("Could not prepare this image.");
    if (png.length <= maxBase64) return png;
    scale *= 0.8;
  }
}

export async function prepareFile(file: File, signal: AbortSignal): Promise<ChatFile> {
  const { name, size, type } = file;
  if (!size) throw new FileProblem("This file is empty.");
  if (size > 10 * 1024 * 1024) throw new FileProblem("Choose a file up to 10 MB.");
  const nameProblem = chatFileNameProblem(name);
  if (nameProblem) throw new FileProblem(nameProblem);
  const heif = /^image\/hei[cf](-sequence)?$/i.test(type) || /\.(heic|heif|hif)$/i.test(name);
  const image =
    heif || /^image\/(png|jpeg|webp|gif)$/i.test(type) || /\.(png|jpe?g|webp|gif)$/i.test(name);
  const pdf = /\.pdf$/i.test(name) || type === "application/pdf";
  try {
    if (image) {
      const bitmap = await imageBitmap(file, heif, signal);
      try {
        signal.throwIfAborted();
        return { kind: "image", name, png: imagePng(bitmap, chatFileLimits.imageBase64) };
      } finally {
        bitmap.close();
      }
    }
    const word = /\.docx$/i.test(name);
    if (!word && !pdf && size > chatFileLimits.characters * 4) throw new FileProblem(tooLong);
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    const content = pdf
      ? await pdfContent(bytes, signal)
      : { text: word ? await wordText(bytes) : decode(bytes) };
    const { text } = content;
    if (!text.trim()) throw new FileProblem("This file contains no text.");
    if (text.length > chatFileLimits.characters) throw new FileProblem(tooLong);
    const problem = chatTextProblem(text);
    if (problem) throw new FileProblem(problem);
    return { kind: "text", name, ...content };
  } catch (error) {
    if (error instanceof FileProblem) throw error;
    throw new FileProblem(
      image
        ? "Could not read this image. Try a JPEG or PNG."
        : pdf
          ? "Choose a readable, unlocked PDF."
          : unreadable,
    );
  }
}
