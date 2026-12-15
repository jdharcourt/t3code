import { Switch as SwitchPrimitive } from "@base-ui/react/switch";

import { cn } from "~/lib/utils";

const SWITCH_CLASS_NAME = [
  "bg-linear-to-b [corner-shape:squircle] supports-[corner-shape:squircle]:rounded-full",
  "data-checked:border-primary/60 data-checked:from-[color-mix(in_oklab,var(--color-primary),black_8%)] data-checked:to-[color-mix(in_oklab,var(--color-primary),black_20%)] data-checked:shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_1px_2px_rgba(0,0,0,0.18)]",
  "data-unchecked:border-border data-unchecked:from-foreground/14 data-unchecked:to-foreground/8 data-unchecked:shadow-[inset_0_1px_2px_rgba(0,0,0,0.08)] dark:data-unchecked:from-input/70 dark:data-unchecked:to-input dark:data-unchecked:shadow-[inset_0_1px_2px_rgba(0,0,0,0.3)]",
  "transition-[border-color,box-shadow,--tw-gradient-from,--tw-gradient-to] duration-200 ease-out motion-reduce:transition-none",
  "data-checked:aria-invalid:border-destructive data-unchecked:aria-invalid:border-destructive",
  "*:bg-linear-to-b *:from-white *:to-notra-thumb *:shadow-[0_0_0_1px_rgba(0,0,0,0.06),0_1px_2px_rgba(0,0,0,0.16)] *:[corner-shape:squircle] *:supports-[corner-shape:squircle]:rounded-full dark:*:from-notra-thumb dark:*:to-notra-thumb-shade dark:*:shadow-[0_0_0_1px_rgba(0,0,0,0.2),0_1px_2px_rgba(0,0,0,0.4)]",
  "*:duration-200 *:ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:*:transition-none",
];

function Switch({
  className,
  size = "default",
  mixed = false,
  ...props
}: SwitchPrimitive.Root.Props & { size?: "default" | "sm"; mixed?: boolean }) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        "inline-flex h-[calc(var(--thumb-size)+2px)] w-[calc(var(--thumb-size)*2-2px)] shrink-0 cursor-pointer items-center rounded-full border p-px outline-none transition-[background-color,box-shadow] duration-200 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background data-checked:bg-primary data-unchecked:bg-input data-disabled:cursor-not-allowed data-disabled:opacity-64 data-[mixed]:bg-input forced-colors:border forced-colors:p-px forced-colors:data-checked:bg-[Highlight]",
        size === "sm"
          ? "[--thumb-size:--spacing(4)] sm:[--thumb-size:--spacing(3.5)]"
          : "[--thumb-size:--spacing(5)] sm:[--thumb-size:--spacing(4)]",
        SWITCH_CLASS_NAME,
        className,
      )}
      data-size={size}
      data-slot="switch"
      data-mixed={mixed ? "" : undefined}
      // Base UI overwrites aria-checked even with undefined; pass it only for mixed state.
      {...(mixed ? { "aria-checked": "mixed" as const } : {})}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "pointer-events-none block size-[calc(var(--thumb-size)-2px)] shrink-0 origin-left in-[[role=switch]:active,[data-slot=label]:active,[data-slot=field-label]:active]:not-data-disabled:scale-x-110 in-[[role=switch]:active,[data-slot=label]:active,[data-slot=field-label]:active]:rounded-[var(--thumb-size)/calc(var(--thumb-size)*1.1)] rounded-(--thumb-size) bg-background shadow-sm/5 dark:data-unchecked:bg-muted-foreground [transition:translate_.15s,border-radius_.15s,scale_.1s_.1s,transform-origin_.15s] data-checked:origin-right data-checked:translate-x-[calc(var(--thumb-size)-4px)] forced-colors:bg-[CanvasText]! forced-colors:data-checked:bg-[HighlightText]!",
          mixed &&
            "translate-x-[calc((var(--thumb-size)-4px)/2)] opacity-70 data-checked:translate-x-[calc((var(--thumb-size)-4px)/2)]",
        )}
        data-slot="switch-thumb"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
