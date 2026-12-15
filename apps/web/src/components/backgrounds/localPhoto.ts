import {
  IMAGE_DIMENSIONS_HEADER_BYTES,
  readImageDimensions,
} from "@t3tools/shared/imageDimensions";

export async function preparePhoto(file: File) {
  if (file.size < 12 || file.size > 8 * 1024 * 1024) return null;
  const header = new Uint8Array(await file.slice(0, IMAGE_DIMENSIONS_HEADER_BYTES).arrayBuffer());
  const view = new DataView(header.buffer);
  const matches =
    (file.type === "image/png" &&
      view.getUint32(0) === 0x89504e47 &&
      view.getUint32(4) === 0x0d0a1a0a) ||
    (file.type === "image/jpeg" && view.getUint16(0) === 0xffd8 && header[2] === 0xff) ||
    (file.type === "image/webp" &&
      view.getUint32(0) === 0x52494646 &&
      view.getUint32(8) === 0x57454250);
  if (!matches) return null;
  const dimensions = readImageDimensions(header);
  if (
    !dimensions ||
    dimensions.width * dimensions.height > 32_000_000 ||
    Math.max(dimensions.width, dimensions.height) > 12_000
  )
    return null;

  const image = await createImageBitmap(file).catch(() => null);
  if (!image) return null;
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 2560 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
  } finally {
    image.close();
  }
}

export function localPhoto(change?: Blob | null) {
  return new Promise<Blob | null>((resolve, reject) => {
    const request = indexedDB.open("waypost:backgrounds", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("images");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("images", change === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("images");
      const read = change === undefined ? store.get("custom") : null;
      if (change === null) store.delete("custom");
      else if (change !== undefined) store.put(change, "custom");
      tx.oncomplete = () => {
        db.close();
        resolve(read?.result instanceof Blob ? read.result : (change ?? null));
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}
