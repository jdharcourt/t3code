import { useAtomValue } from "@effect/atom-react";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages } from "gt-react";
import { ChartNoAxesColumnIcon, ChevronRightIcon } from "lucide-react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { providerClients } from "../settings/providerDriverMeta";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";
import { Link } from "@tanstack/react-router";
import { useSidebarMobile } from "../ui/sidebar";

export function SidebarUsage() {
  const gt = useGT();
  const m = useMessages();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const limits = collectLimitPools(collectLimitAccounts(presentations), now)
    .flatMap((pool) =>
      displayLimitWindows(pool).map((window) => ({
        provider: providerClients.get(pool.driver)?.label ?? String(pool.driver),
        window,
      })),
    )
    .sort((a, b) => a.window.remainingPercent - b.window.remainingPercent)
    .slice(0, 2);

  return (
    <div className="border-t border-sidebar-border pt-2">
      <Link
        to="/usage"
        onClick={() => {
          if (isMobile) setOpenMobile(false);
          if (limits.length)
            saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "limits" });
        }}
        className="flex flex-col gap-2 rounded-md p-2 text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div className="flex items-center gap-2 text-sm font-medium text-sidebar-foreground">
          <ChartNoAxesColumnIcon className="size-4" />
          <T>Usage</T>
          <ChevronRightIcon className="ml-auto size-3.5 text-sidebar-muted-foreground" />
        </div>
        {limits.map(({ provider, window }) => {
          const percent = usageLimitDisplayPercent(window.remainingPercent, showUsed);
          const reset = window.resets.find((entry) => entry.at > now && entry.restoresPercent > 0);
          const label = `${provider} · ${window.label}`;
          return (
            <div
              key={`${provider}:${window.kind}:${window.id}`}
              className="flex flex-col gap-1 text-xs tabular-nums"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="truncate">{label}</span>
                <span className="shrink-0 font-medium text-sidebar-foreground">
                  {showUsed ? gt`${{ percent }}% used` : gt`${{ percent }}% left`}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <div className="h-1 flex-1 overflow-hidden rounded-sm bg-sidebar-border">
                  <div
                    className={cn(
                      "h-full",
                      window.remainingPercent <= 10
                        ? "bg-error"
                        : window.remainingPercent <= 20
                          ? "bg-warning"
                          : "bg-primary",
                    )}
                    style={{ width: `${percent}%` }}
                  />
                </div>
                {reset ? (
                  <span>{gt`Resets in ${{ time: formatDuration(reset.at - now, m) }}`}</span>
                ) : null}
              </div>
            </div>
          );
        })}
      </Link>
    </div>
  );
}
