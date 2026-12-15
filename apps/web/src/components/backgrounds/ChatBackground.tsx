import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { localPhoto } from "./localPhoto";
import { drawPixelScene, pixelScenes } from "./pixelScenes";
import { useSpotify } from "./spotify";

export const photoScenes = ["tetons", "apollo", "earthrise"] as const;
const Scene = Schema.Literals(["none", ...pixelScenes, ...photoScenes, "custom"]);
const SceneSettings = {
  scene: Scene,
  seed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999999 })),
};
const PlaylistChoices = Schema.Array(
  Schema.Struct({ key: Schema.String.check(Schema.isPattern(/^[\w-]{22}$/)), ...SceneSettings }),
);
const Background = Schema.Struct({
  ...SceneSettings,
  strength: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 40 })),
  ascii: Schema.Boolean,
  photoRevision: Schema.Int,
});

const initial: typeof Background.Type = {
  scene: "orbit",
  seed: 1,
  strength: 20,
  ascii: false,
  photoRevision: 0,
};

export function useChatBackground() {
  const [fallback, setFallback] = useLocalStorage("waypost:background", initial, Background);
  const [choices, setChoices] = useLocalStorage("waypost:playlist-scenes", [], PlaylistChoices);
  const { playlist } = useSpotify();
  const active = playlist && (choices.find((choice) => choice.key === playlist.key) ?? playlist);
  const background =
    active && (active.scene !== "custom" || fallback.photoRevision)
      ? { ...fallback, scene: active.scene, seed: active.seed }
      : fallback;
  const setBackground = (change: (current: typeof Background.Type) => typeof Background.Type) => {
    const next = change(background);
    if (!next.photoRevision && background.photoRevision) {
      setChoices((prev) => prev.filter((item) => item.scene !== "custom"));
    }
    if (!playlist) {
      setFallback(next);
      return;
    }
    if (next.scene !== background.scene || next.seed !== background.seed) {
      setChoices((prev) =>
        [
          { key: playlist.key, scene: next.scene, seed: next.seed },
          ...prev.filter((item) => item.key !== playlist.key),
        ].slice(0, 128),
      );
    }
    if (
      next.photoRevision !== fallback.photoRevision ||
      next.strength !== fallback.strength ||
      next.ascii !== fallback.ascii
    ) {
      setFallback((prev) => ({
        ...prev,
        scene: prev.scene === "custom" && !next.photoRevision ? "none" : prev.scene,
        strength: next.strength,
        ascii: next.ascii,
        photoRevision: next.photoRevision,
      }));
    }
  };
  return { background, setBackground, setChoices };
}

function drawPhoto(
  canvas: HTMLCanvasElement,
  source: ImageBitmap | HTMLImageElement,
  ascii: boolean,
  ink: string,
  preview: boolean,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (!ascii) {
    canvas.width = source.width;
    canvas.height = source.height;
    ctx.drawImage(source, 0, 0);
    return;
  }
  const sample = document.createElement("canvas");
  const scale = Math.min(168 / source.width, 138 / source.height) * (preview ? 0.4 : 1);
  const columns = Math.max(1, Math.round(source.width * scale));
  const rows = Math.max(1, Math.round(source.height * scale * 0.625));
  sample.width = columns;
  sample.height = rows;
  const cells = sample.getContext("2d");
  if (!cells) return;
  cells.imageSmoothingQuality = "high";
  cells.drawImage(source, 0, 0, columns, rows);
  const pixels = cells.getImageData(0, 0, columns, rows).data;
  canvas.width = columns * 10;
  canvas.height = rows * 16;
  ctx.fillStyle = "#10110f";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalAlpha = preview ? 0.6 : 0.32;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  ctx.globalAlpha = 1;
  ctx.fillStyle = ink;
  ctx.font = "bold 16px monospace";
  ctx.textBaseline = "top";
  ctx.scale(10 / ctx.measureText("M").width, 1);
  const ramp = "  ..,:;i!+*x%$#@";
  for (let y = 0; y < rows; y++) {
    let line = "";
    for (let x = 0; x < columns; x++) {
      const i = (y * columns + x) * 4;
      const luma =
        ((pixels[i]! * 0.2126 + pixels[i + 1]! * 0.7152 + pixels[i + 2]! * 0.0722) *
          pixels[i + 3]!) /
        65025;
      line += ramp[Math.round(Math.sqrt(luma) * (ramp.length - 1))]!;
    }
    ctx.fillText(line, 0, y * 16);
  }
}

async function drawLocalPhoto(
  canvas: HTMLCanvasElement,
  ascii: boolean,
  preview: boolean,
  cancelled: () => boolean,
) {
  const blob = await localPhoto();
  if (!blob || cancelled()) return;
  const bitmap = await createImageBitmap(blob);
  try {
    if (!cancelled()) drawPhoto(canvas, bitmap, ascii, "#f8ebd3", preview);
  } finally {
    bitmap.close();
  }
}

export function SceneCanvas({
  scene,
  seed,
  ascii,
  photoRevision,
  preview = false,
}: Omit<typeof Background.Type, "strength"> & { preview?: boolean }) {
  const pixel = pixelScenes.find((name) => name === scene);
  const paintCanvas = (canvas: HTMLCanvasElement | null) => {
    if (!canvas) return;
    if (pixel) {
      drawPixelScene(canvas, pixel, seed);
      return;
    }
    canvas.width = 0;
    let cancelled = false;
    const paint = async () => {
      if (scene === "custom") {
        await drawLocalPhoto(canvas, ascii, preview, () => cancelled);
      } else if (scene !== "none") {
        const image = new Image();
        image.src = "/scenes/" + scene + ".webp";
        await image.decode();
        if (!cancelled)
          drawPhoto(
            canvas,
            image,
            true,
            scene === "tetons" ? "#c9dda9" : scene === "apollo" ? "#f1bd86" : "#f2eee7",
            preview,
          );
      }
    };
    void paint().catch(() => {
      if (!cancelled) canvas.width = 0;
    });
    return () => {
      cancelled = true;
    };
  };
  return (
    <canvas
      aria-hidden
      key={scene === "custom" ? photoRevision : scene}
      ref={paintCanvas}
      className={cn("block size-full object-cover", pixel && "[image-rendering:pixelated]")}
    />
  );
}

export function ChatBackground() {
  const { background } = useChatBackground();
  if (background.scene === "none") return null;
  const texture =
    background.scene === "custom"
      ? background.ascii
      : photoScenes.some((name) => name === background.scene);
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 -z-10 overflow-hidden select-none"
      data-chat-background={background.scene}
      style={{ opacity: background.strength / 100 }}
    >
      <div className={cn("size-full", texture && "opacity-55")}>
        <SceneCanvas {...background} />
      </div>
    </div>
  );
}
