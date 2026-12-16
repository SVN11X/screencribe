import test from 'node:test';
import assert from 'node:assert/strict';
import { createBatteryGuard } from '../src/battery-guard.js';

class FakeBattery extends EventTarget {
  constructor(level, charging) {
    super();
    this.level = level;
    this.charging = charging;
  }
  update({ level = this.level, charging = this.charging }) {
    const levelChanged = level !== this.level;
    const chargingChanged = charging !== this.charging;
    this.level = level;
    this.charging = charging;
    if (chargingChanged) this.dispatchEvent(new Event('chargingchange'));
    if (levelChanged) this.dispatchEvent(new Event('levelchange'));
  }
}

test('warns on low battery, auto-stops on critical drain, and resets when plugged in', async () => {
  const battery = new FakeBattery(0.5, false);
  const events = [];
  const guard = createBatteryGuard({
    getBattery: async () => battery,
    onLow: (detail) => events.push(['low', detail.percent]),
    onCritical: (detail) => events.push(['critical', detail.percent]),
  });

  assert.equal(await guard.start(), true);
  assert.deepEqual(events, []);

  battery.update({ level: 0.12 });
  battery.update({ level: 0.1 });
  assert.deepEqual(events, [['low', 12]]);

  battery.update({ level: 0.05 });
  battery.update({ level: 0.04 });
  assert.deepEqual(events, [
    ['low', 12],
    ['critical', 5],
  ]);

  // Plugging in resets warnings for a future drop.
  battery.update({ charging: true, level: 0.2 });
  battery.update({ charging: false, level: 0.11 });
  assert.deepEqual(events, [
    ['low', 12],
    ['critical', 5],
    ['low', 11],
  ]);

  guard.stop();
  battery.update({ level: 0.03 });
  assert.equal(events.length, 3);
});

test('starting below critical warns immediately and auto-stops only on further drop', async () => {
  const battery = new FakeBattery(0.04, false);
  const events = [];
  const guard = createBatteryGuard({
    getBattery: async () => battery,
    onLow: (detail) => events.push(['low', detail.percent, detail.critical]),
    onCritical: (detail) => events.push(['critical', detail.percent]),
  });

  await guard.start();
  assert.deepEqual(events, [['low', 4, true]]);

  battery.update({ level: 0.03 });
  assert.deepEqual(events, [
    ['low', 4, true],
    ['critical', 3],
  ]);
  guard.stop();
});

test('handles browsers without Battery Status API', async () => {
  const guard = createBatteryGuard({ getBattery: undefined });
  assert.equal(await guard.start(), false);
  guard.stop();
});
