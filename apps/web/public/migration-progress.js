const migrationPanel = document.getElementById("boot-shell-progress");
const readMigrationProgress = window.desktopBridge?.getDatabaseMigrationProgress;
if (readMigrationProgress && migrationPanel) {
  const byId = (id) => document.getElementById(`boot-shell-progress-${id}`);
  const [done, step, count, elapsedLabel, hint] = ["done", "step", "count", "elapsed", "hint"].map(
    byId,
  );
  // The step clock shows a long migration is still working, not stuck.
  let stepKey = "";
  let stepStartedAt = 0;
  const formatElapsed = (ms) => {
    const seconds = Math.floor(ms / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  };
  const render = (progress) => {
    if (!migrationPanel.isConnected) return;
    const connecting = migrationPanel.dataset.connecting;
    const waiting = performance.now();
    migrationPanel.hidden = !progress && (!connecting || waiting < 5000);
    if (migrationPanel.hidden) return;
    byId("title").hidden = !progress;
    byId("track").hidden = !progress;
    if (!progress) {
      if (count.textContent !== connecting) count.textContent = connecting;
      elapsedLabel.textContent = ` · ${formatElapsed(waiting)}`;
      hint.hidden = true;
      return;
    }
    const key = `${progress.current}/${progress.total}`;
    if (key !== stepKey) {
      stepKey = key;
      stepStartedAt = Date.now();
    }
    const elapsed = Date.now() - stepStartedAt;
    done.style.width = `${((progress.current - 1) / progress.total) * 100}%`;
    step.style.width = `${(progress.current / progress.total) * 100}%`;
    // Only the step count is live; announcing the clock would interrupt every second.
    const countText = `Step ${progress.current} of ${progress.total}`;
    if (count.textContent !== countText) count.textContent = countText;
    elapsedLabel.textContent = elapsed >= 3000 ? ` · ${formatElapsed(elapsed)}` : "";
    hint.hidden = !progress.long && elapsed < 15000;
  };
  const updateMigrationProgress = async () => {
    if (!migrationPanel.isConnected) return;
    try {
      render(await readMigrationProgress());
    } catch {
      render(null);
    }
    if (migrationPanel.isConnected) setTimeout(updateMigrationProgress, 1000);
  };
  void updateMigrationProgress();
}
