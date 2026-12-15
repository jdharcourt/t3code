import { expect, it } from "vite-plus/test";
import { localPhoto, preparePhoto } from "./localPhoto";
import { drawPixelScene, pixelScenes } from "./pixelScenes";

function sampleImage(width: number, height: number, type = "image/png") {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.fillRect(0, 0, width, height);
  return canvas.convertToBlob({ type });
}

it.each(pixelScenes)("renders a repeatable, adjustable %s landscape", (scene) => {
  const canvas = document.createElement("canvas");
  drawPixelScene(canvas, scene, 83);
  const original = canvas.toDataURL();
  expect(canvas.width).toBe(400);
  expect(canvas.height).toBe(240);
  drawPixelScene(canvas, scene, 84);
  expect(canvas.toDataURL() === original).toBe(false);
  drawPixelScene(canvas, scene, 83);
  expect(canvas.toDataURL() === original).toBe(true);
});

it.each(["image/png", "image/jpeg", "image/webp"])(
  "reads, bounds and re-encodes %s",
  async (type) => {
    const source = await sampleImage(3200, 120, type);
    const photo = await preparePhoto(new File([source], "photo", { type }));
    expect(photo?.type).toBe("image/webp");
    const image = await createImageBitmap(photo!);
    expect([image.width, image.height]).toEqual([2560, 96]);
    image.close();
  },
);

it("rejects disguised, corrupt and oversized images", async () => {
  const image = await sampleImage(8, 8);
  const png = { type: "image/png" };
  const oversized = await image.arrayBuffer();
  new DataView(oversized).setUint32(16, 30000000);
  for (const file of [
    new File(["<html>not an image</html>"], "image.png", png),
    new File([image], "image.jpeg", { type: "image/jpeg" }),
    new File([image.slice(0, 24)], "image.png", png),
    new File([image, new Uint8Array(8 * 1024 * 1024)], "image.png", png),
    new File([oversized], "image.png", png),
  ]) {
    expect(await preparePhoto(file)).toBeNull();
  }
});

it("deletes the local upload when it is removed", async () => {
  const source = await sampleImage(40, 24);
  try {
    await localPhoto(source);
    expect((await localPhoto())?.size).toBe(source.size);
  } finally {
    await localPhoto(null);
  }
  expect(await localPhoto()).toBeNull();
});
