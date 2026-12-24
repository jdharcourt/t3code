import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentIdentificationMode } from "@t3tools/contracts/settings";

import { APP_STAGE_LABEL } from "../branding";
import { resolveServerBackedAppStageLabel } from "../branding.logic";
import { primaryServerConfigAtom } from "../state/server";

export type SidebarStageBackdropVariant = "nightly" | "dev";
export type EnvironmentIdentificationPillLabel = "Dev" | "Nightly";

export function resolveSidebarStageBackdropVariant(
  stageLabel: string,
  mode: EnvironmentIdentificationMode = "artwork",
): SidebarStageBackdropVariant | null {
  if (mode === "nightly-artwork") return "nightly";
  if (mode === "dev-artwork") return "dev";
  if (mode !== "artwork") return null;
  const normalized = stageLabel.trim().toLowerCase();
  if (normalized === "nightly") return "nightly";
  if (normalized === "dev") return "dev";
  return null;
}

export function resolveEnvironmentIdentificationPillLabel(
  stageLabel: string,
): EnvironmentIdentificationPillLabel | null {
  const normalized = stageLabel.trim().toLowerCase();
  // oxlint-disable-next-line t3code/no-untranslated-copy -- release channel names
  if (normalized === "dev") return "Dev";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- release channel names
  if (normalized === "nightly") return "Nightly";
  return null;
}

export function useEnvironmentStageLabel(): string {
  const primaryServerVersion = useAtomValue(
    primaryServerConfigAtom,
    (config) => config?.environment.serverVersion ?? null,
  );

  return resolveServerBackedAppStageLabel({
    primaryServerVersion,
    fallbackStageLabel: APP_STAGE_LABEL,
  });
}

export function useSidebarStageBackdropVariant(
  mode: EnvironmentIdentificationMode,
): SidebarStageBackdropVariant | null {
  return resolveSidebarStageBackdropVariant(useEnvironmentStageLabel(), mode);
}

export function SidebarStageBackdrop({ variant }: { variant: SidebarStageBackdropVariant }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 z-0 select-none overflow-hidden"
    >
      <StageBackdropArt variant={variant} />
    </div>
  );
}

function StageBackdropArt({ variant }: { variant: SidebarStageBackdropVariant }) {
  return (
    <div className="h-full bg-waypost-sky">
      <svg
        data-stage-art={variant}
        viewBox="0 0 256 80"
        className="ml-auto h-full"
        aria-hidden
        shapeRendering="crispEdges"
      >
        <path
          fill={variant === "dev" ? "#a3ad76" : "#df915e"}
          d="M209 8h12v2h4v4h2v12h-2v4h-4v2h-12v-2h-4v-4h-2V14h2v-4h4Z"
        />
        <path
          fill="var(--color-waypost-ridge)"
          d="M98 54h9v-4h9v-3h10v-4h12v-4h8v-4h14v4h8v4h15v-6h10v-4h6v-4h9v-4h6v4h8v4h11v4h23v43H98Z"
        />
        <path
          fill="var(--color-waypost-hill)"
          d="M0 50h85v-4h19v-3h8v-4h12v4h6v4h12v4h18v-4h26v-5h19v-4h10v-4h13v-4h11v-4h17v54H0Z"
        />
        <path
          fill="var(--color-waypost-pines)"
          d="M0 52h146v-3h14v-3h8v-7h-3v-4h3v-6h2v-5h2v5h2v6h3v4h-3v8h24v-4h24v-4h18v-6h16v47H0Z"
        />
        <path fill="var(--color-waypost-star)" d="M140 14h2v2h-2zm45 1h2v2h-2zm53 3h2v2h-2z" />
      </svg>
    </div>
  );
}
