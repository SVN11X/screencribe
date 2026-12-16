// Monitors device battery (when the browser exposes navigator.getBattery)
// to warn on low battery and stop + flush an active recording before power loss.

export const BATTERY_WARNING_LEVEL = 0.12;
export const BATTERY_CRITICAL_LEVEL = 0.05;

export function createBatteryGuard({
  getBattery = globalThis.navigator?.getBattery?.bind(globalThis.navigator),
  warningLevel = BATTERY_WARNING_LEVEL,
  criticalLevel = BATTERY_CRITICAL_LEVEL,
  onLow,
  onCritical,
} = {}) {
  let battery = null;
  let active = false;
  let warned = false;
  let triggeredCritical = false;
  let initialLevel = 1;
  let startedBelowCritical = false;

  const evaluate = (isInitial = false) => {
    if (!active || !battery) return;
    if (battery.charging) {
      warned = false;
      triggeredCritical = false;
      startedBelowCritical = false;
      return;
    }
    const level = Number(battery.level);
    if (!Number.isFinite(level)) return;
    const percent = Math.max(0, Math.min(100, Math.round(level * 100)));

    if (isInitial) {
      initialLevel = level;
      startedBelowCritical = level <= criticalLevel;
      if (level <= warningLevel) {
        warned = true;
        onLow?.({ level, percent, critical: startedBelowCritical });
      }
      return;
    }

    if (
      !triggeredCritical &&
      level <= criticalLevel &&
      (!startedBelowCritical || level < initialLevel)
    ) {
      triggeredCritical = true;
      warned = true;
      onCritical?.({ level, percent });
      return;
    }

    if (!warned && level <= warningLevel) {
      warned = true;
      onLow?.({ level, percent, critical: false });
    }
  };

  const onBatteryEvent = () => evaluate(false);

  return {
    async start() {
      if (active || typeof getBattery !== 'function') return false;
      active = true;
      warned = false;
      triggeredCritical = false;
      try {
        const manager = await getBattery();
        if (!active || !manager) return false;
        battery = manager;
        battery.addEventListener('levelchange', onBatteryEvent);
        battery.addEventListener('chargingchange', onBatteryEvent);
        evaluate(true);
        return true;
      } catch {
        active = false;
        return false;
      }
    },

    stop() {
      active = false;
      if (battery) {
        battery.removeEventListener('levelchange', onBatteryEvent);
        battery.removeEventListener('chargingchange', onBatteryEvent);
        battery = null;
      }
    },
  };
}
