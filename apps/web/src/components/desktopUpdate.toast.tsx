import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts/ipc";
import { type M, getMessages, msg, T } from "gt-react";
import { ArrowRightIcon } from "lucide-react";

import {
  getDesktopUpdateDownloadedVersion,
  getDesktopUpdateReleaseUrl,
} from "./desktopUpdate.logic";
import { InlineButton } from "./ui/button";
import { toastManager } from "./ui/toast";

type DesktopUpdateShell = Pick<DesktopBridge, "openExternal">;

export async function openDesktopUpdateReleaseNotes(
  shell: DesktopUpdateShell | undefined,
  releaseUrl: string,
): Promise<void> {
  try {
    if (shell && (await shell.openExternal(releaseUrl))) return;
  } catch {}
  toastManager.add({
    type: "error",
    title: (await getMessages())(msg("Unable to open release notes")),
  });
}

function ReleaseNotesLink({
  shell,
  releaseUrl,
}: {
  shell: DesktopUpdateShell;
  releaseUrl: string;
}) {
  return (
    <span className="ms-2">
      {" "}
      <InlineButton
        tone="muted"
        onClick={() => {
          void openDesktopUpdateReleaseNotes(shell, releaseUrl);
        }}
      >
        <T>Read more</T>
        <ArrowRightIcon
          aria-hidden
          className="ml-1 inline size-3 -rotate-45 align-[-0.125em]"
          strokeWidth={2.25}
        />
      </InlineButton>
    </span>
  );
}

export function showDesktopUpdateDownloadedToast(
  shell: DesktopUpdateShell,
  state: DesktopUpdateState,
  m: M,
): void {
  const releaseUrl = getDesktopUpdateReleaseUrl(getDesktopUpdateDownloadedVersion(state));
  toastManager.add({
    type: "success",
    title: m(msg("Update downloaded")),
    description: (
      <>
        <T>Restart the app from the update button to install it.</T>
        {releaseUrl ? <ReleaseNotesLink releaseUrl={releaseUrl} shell={shell} /> : null}
      </>
    ),
  });
}
