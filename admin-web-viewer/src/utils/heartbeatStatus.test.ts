import { describe, expect, it } from 'vitest';
import { evaluateHeartbeatStatus, OFFLINE_THRESHOLD_MS, WARNING_THRESHOLD_MS } from './heartbeatStatus';

const NOW = Date.UTC(2026, 11, 15, 3, 0, 0);

describe('evaluateHeartbeatStatus', () => {
  it('未受信 (undefined) は OFFLINE', () => {
    expect(evaluateHeartbeatStatus(undefined, NOW)).toBe('OFFLINE');
  });

  it('直前に受信していれば ONLINE', () => {
    expect(evaluateHeartbeatStatus(NOW, NOW)).toBe('ONLINE');
  });

  it('2時間ちょうどは ONLINE', () => {
    expect(evaluateHeartbeatStatus(NOW - WARNING_THRESHOLD_MS, NOW)).toBe('ONLINE');
  });

  it('2時間を1ms超えると WARNING', () => {
    expect(evaluateHeartbeatStatus(NOW - WARNING_THRESHOLD_MS - 1, NOW)).toBe('WARNING');
  });

  it('24時間ちょうどは WARNING', () => {
    expect(evaluateHeartbeatStatus(NOW - OFFLINE_THRESHOLD_MS, NOW)).toBe('WARNING');
  });

  it('24時間を1ms超えると OFFLINE', () => {
    expect(evaluateHeartbeatStatus(NOW - OFFLINE_THRESHOLD_MS - 1, NOW)).toBe('OFFLINE');
  });

  it('端末時計が進んでいて未来時刻でも ONLINE', () => {
    expect(evaluateHeartbeatStatus(NOW + 60_000, NOW)).toBe('ONLINE');
  });
});
