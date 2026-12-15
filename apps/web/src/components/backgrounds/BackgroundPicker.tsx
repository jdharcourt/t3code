import { T, useGT } from "gt-react";
import {
  CheckIcon,
  DicesIcon,
  ImageIcon,
  ImageOffIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { cn } from "../../lib/utils";
import { Button, notraButtonDepth } from "../ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { SidebarMenuButton } from "../ui/sidebar";
import { StepSlider } from "../ui/step-slider";
import { Switch } from "../ui/switch";
import { photoScenes, SceneCanvas, useChatBackground } from "./ChatBackground";
import { localPhoto, preparePhoto } from "./localPhoto";
import { pixelScenes } from "./pixelScenes";
import { SpotifyBackground, SpotifySetup } from "./SpotifyBackground";

const strengths = [5, 10, 15, 20, 25, 30, 35, 40] as const;

export function BackgroundPicker({ sidebar = false }: { sidebar?: boolean }) {
  const gt = useGT();
  return (
    <Dialog>
      <DialogTrigger
        render={
          sidebar ? (
            <SidebarMenuButton
              size="icon"
              title={gt`Chat background`}
              aria-label={gt`Chat background`}
            />
          ) : (
            <Button variant="outline" />
          )
        }
      >
        <ImageIcon aria-hidden />
        {sidebar ? null : <T>Choose background</T>}
      </DialogTrigger>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Chat background</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <BackgroundOptions />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function BackgroundOptions() {
  const gt = useGT();
  const { background, setBackground, setChoices } = useChatBackground();
  const input = useRef<HTMLInputElement>(null);
  const ascii = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState(false);
  if (setup) return <SpotifySetup onClose={() => setSetup(false)} />;
  const names = {
    orbit: gt`Orbit`,
    lookout: gt`Lookout`,
    radio: gt`Radio tower`,
    tetons: gt`Tetons`,
    apollo: gt`Apollo 11`,
    earthrise: gt`Earthrise`,
    custom: gt`Your image`,
  };
  const upload = async (file: File | null) => {
    setBusy(true);
    setError(null);
    try {
      const photo = file ? await preparePhoto(file) : null;
      if (file && !photo) {
        setError(gt`Choose a valid PNG, JPEG or WebP up to 8 MB and 32 megapixels.`);
        setBusy(false);
        return;
      }
      await localPhoto(photo);
      setBackground((prev) => ({
        ...prev,
        scene: photo ? "custom" : prev.scene === "custom" ? "none" : prev.scene,
        photoRevision: photo ? Date.now() : 0,
      }));
    } catch {
      setError(
        gt`Could not save your image on this device. Check available storage and try again.`,
      );
    }
    setBusy(false);
  };
  const tile = (scene: keyof typeof names) => {
    const chosen = background.scene === scene;
    return (
      <button
        key={scene}
        type="button"
        aria-pressed={chosen}
        className={cn(
          "min-w-0 cursor-pointer rounded-lg border p-1 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          notraButtonDepth({ variant: "outline" }),
          chosen && "border-primary ring-1 ring-inset ring-primary",
        )}
        onClick={() => setBackground((prev) => ({ ...prev, scene }))}
      >
        <div className="aspect-[5/3] overflow-hidden rounded-md bg-muted">
          <SceneCanvas {...background} scene={scene} preview />
        </div>
        <div className="flex items-center justify-between gap-1 px-1 pt-1.5 pb-0.5 text-xs font-medium">
          <span className="truncate">{names[scene]}</span>
          {chosen ? <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" /> : null}
        </div>
      </button>
    );
  };
  return (
    <div className="flex flex-col gap-4">
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">
            <T>Pixel art</T>
          </h3>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setBackground((prev) => ({
                ...prev,
                seed: (prev.seed + 1) % 1000000,
                scene: pixelScenes.find((scene) => scene === prev.scene) ?? "orbit",
              }))
            }
          >
            <DicesIcon aria-hidden />
            <T>Generate another</T>
          </Button>
        </div>
        <div className="grid grid-cols-3 gap-2">{pixelScenes.map(tile)}</div>
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-medium">
          <T>ASCII photographs</T>
        </h3>
        <div className="grid grid-cols-3 gap-2">{photoScenes.map(tile)}</div>
      </section>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={background.scene === "none" ? "default" : "outline"}
          aria-pressed={background.scene === "none"}
          onClick={() => setBackground((prev) => ({ ...prev, scene: "none" }))}
        >
          <ImageOffIcon aria-hidden />
          <T>No background</T>
        </Button>
        <input
          type="file"
          ref={input}
          hidden
          accept="image/png,image/jpeg,image/webp"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void upload(file);
          }}
        />
        <Button variant="outline" loading={busy} onClick={() => input.current?.click()}>
          <UploadIcon aria-hidden />
          {background.photoRevision ? <T>Replace image</T> : <T>Upload image</T>}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-error-foreground">
          {error}
        </p>
      ) : null}
      {background.photoRevision ? (
        <div className="grid grid-cols-3 items-center gap-2">
          {tile("custom")}
          <div className="col-span-2 flex items-center justify-between gap-2 pl-2">
            <label htmlFor={ascii} className="flex items-center gap-2 text-sm">
              <Switch
                id={ascii}
                checked={background.ascii}
                onCheckedChange={(checked) =>
                  setBackground((prev) => ({ ...prev, scene: "custom", ascii: checked }))
                }
              />
              <T>ASCII</T>
            </label>
            <Button
              size="sm"
              variant="ghost-destructive"
              disabled={busy}
              onClick={() => void upload(null)}
            >
              <Trash2Icon aria-hidden />
              <T>Remove</T>
            </Button>
          </div>
        </div>
      ) : null}
      {background.scene !== "none" ? (
        <div className="space-y-2 border-t border-border pt-3">
          <div className="flex items-center justify-between text-sm font-medium">
            <T>Opacity</T>
            <output className="tabular-nums text-muted-foreground">{gt`${{ percent: background.strength }}%`}</output>
          </div>
          <StepSlider
            aria-label={gt`Background opacity`}
            steps={strengths}
            value={background.strength}
            hideLabels
            getValueText={(percent) => gt`${{ percent }}%`}
            onValueChange={(strength) => setBackground((prev) => ({ ...prev, strength }))}
          />
        </div>
      ) : null}
      <SpotifyBackground onSetup={() => setSetup(true)} onClear={() => setChoices([])} />
    </div>
  );
}
