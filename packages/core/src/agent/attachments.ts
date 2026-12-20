import { crc32, inflateSync } from "node:zlib";
import type { ChatAttachment } from "../chat";
import { safePath, sensitive } from "./repository";

// Accept only the small, non-interlaced RGB(A) PNGs produced by the composer.
// Reject text, profiles, animation, trailing data and compressed size surprises.
function screenshot(encoded: string): boolean {
  const png = Buffer.from(encoded, "base64");
  if (png.length < 57 || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return false;
  const width = png.readUInt32BE(16),
    height = png.readUInt32BE(20);
  if (!width || !height || width > 1600 || height > 1600 || width * height > 1600000) return false;
  if (png[24] !== 8 || (png[25] !== 2 && png[25] !== 6) || png[26] || png[27] || png[28])
    return false;
  const data: Buffer[] = [];
  for (let i = 8; i + 12 <= png.length;) {
    const size = png.readUInt32BE(i);
    const end = i + 8 + size;
    if (end + 4 > png.length || crc32(png.subarray(i + 4, end)) !== png.readUInt32BE(end))
      return false;
    const type = png.toString("latin1", i + 4, i + 8);
    if (i === 8) {
      if (type !== "IHDR" || size !== 13) return false;
    } else if (type === "IDAT") data.push(png.subarray(i + 8, end));
    else if (type === "IEND" && !size && end + 4 === png.length) {
      const bytes = height * (1 + width * (png[25] === 2 ? 3 : 4));
      try {
        return inflateSync(Buffer.concat(data), { maxOutputLength: bytes }).length === bytes;
      } catch {
        return false;
      }
    } else if (!(type === "sRGB" && size === 1) && !(type === "pHYs" && size === 9)) return false;
    i = end + 4;
  }
  return false;
}

export function attachmentProblem(attachment: ChatAttachment, images: boolean) {
  if (attachment.kind === "screenshot") {
    if (!images)
      return "Screenshots are unavailable for this model. Attach a text excerpt instead.";
    if (!screenshot(attachment.png)) return "Use a smaller screenshot without embedded metadata.";
  }
  if (attachment.kind === "source" && !safePath(attachment.path))
    return "Choose a readable repository file.";
  if (
    attachment.kind === "excerpt" &&
    (sensitive.test(attachment.text) ||
      /[\p{Cf}\p{Cs}\p{Cc}]/u.test(attachment.text.replace(/[\n\r\t]/g, "")) ||
      /(?:token|password|secret|api[-_]?key|authorization)\s*[:=]\s*\S+/iu.test(attachment.text))
  )
    return "Remove credentials and control characters from the excerpt.";
  return undefined;
}
