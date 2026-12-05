import { Limits, PhotoMediaType } from "@household/contracts";

export type PhotoUpload = { mediaType: PhotoMediaType; data: string };

function base64(bytes: ArrayBuffer): string {
  let binary = "";
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * RTN-1: a photo from the camera or the library, ready to send. A PNG already small enough goes as it
 * is; anything else is redrawn as a JPEG no longer than the model reads on its long edge, with none of
 * the camera's details (location, time). Null when the browser can't open it.
 */
export async function photoForUpload(file: File): Promise<PhotoUpload | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const longEdge = Math.max(bitmap.width, bitmap.height);
    // limit: photoMaxEdgePx
    const fits = longEdge <= Limits.photoMaxEdgePx.value;
    // limit: maxPhotoBytes
    const small = file.size <= Limits.maxPhotoBytes.value;
    // A camera's JPEG (or a WebP) carries where and when it was taken: it is always redrawn, which leaves
    // that behind. A small PNG (a screenshot, a scan) goes as it is.
    if (fits && small && file.type === PhotoMediaType.png) {
      bitmap.close();
      return { mediaType: PhotoMediaType.png, data: base64(await file.arrayBuffer()) };
    }
    // limit: photoMaxEdgePx
    const scale = Math.min(1, Limits.photoMaxEdgePx.value / longEdge);
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type: PhotoMediaType.jpeg, quality: 0.85 });
    return { mediaType: PhotoMediaType.jpeg, data: base64(await blob.arrayBuffer()) };
  } catch {
    return null;
  }
}
