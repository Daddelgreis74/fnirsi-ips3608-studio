const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { generateSweepSteps, normalizeSequenceSteps } = require('../src/renderer/automation');

describe('IPS3608Automation Sweep & Sequencer', () => {
  it('generates ascending voltage sweep steps and includes final stop step', () => {
    const steps = generateSweepSteps({
      mode: 'voltage',
      fixedValue: 2.0,
      start: 1.0,
      stop: 5.5,
      step: 2.0,
      dwellSec: 1.5
    });

    assert.deepEqual(
      steps.map((s) => ({ v: s.voltage, a: s.current, ms: s.dwellMs })),
      [
        { v: 1.0, a: 2.0, ms: 1500 },
        { v: 3.0, a: 2.0, ms: 1500 },
        { v: 5.0, a: 2.0, ms: 1500 },
        { v: 5.5, a: 2.0, ms: 1500 }
      ]
    );
  });

  it('generates descending current sweep steps clamped to hardware limits', () => {
    const steps = generateSweepSteps({
      mode: 'current',
      fixedValue: 50.0,
      start: 10.0,
      stop: 2.0,
      step: 2.0,
      dwellSec: 0.1,
      maxV: 36.0,
      maxA: 8.2
    });

    assert.equal(steps[0].voltage, 36.0);
    assert.equal(steps[0].current, 8.2);
    assert.equal(steps[0].dwellMs, 200);
    assert.equal(steps[steps.length - 1].current, 2.0);
  });

  it('returns empty array for invalid sweep step or non-finite inputs', () => {
    assert.deepEqual(generateSweepSteps({ step: 0 }), []);
    assert.deepEqual(generateSweepSteps({ step: -1 }), []);
    assert.deepEqual(generateSweepSteps({ start: 'abc' }), []);
  });

  it('normalizes sequence rows and cycle counts', () => {
    const res = normalizeSequenceSteps(
      [
        { voltage: 5.0, current: 1.5, dwellSec: 0.05 },
        { voltage: 40.0, current: 12.0, dwellSec: 3.0 },
        { voltage: 'bad', current: 1.0, dwellSec: 1.0 }
      ],
      { maxV: 36.0, maxA: 8.2, cycles: 0 }
    );

    assert.equal(res.cycles, 0);
    assert.equal(res.steps.length, 2);
    assert.deepEqual(res.steps[0], { index: 0, voltage: 5.0, current: 1.5, dwellMs: 200 });
    assert.deepEqual(res.steps[1], { index: 1, voltage: 36.0, current: 8.2, dwellMs: 3000 });
  });
});
