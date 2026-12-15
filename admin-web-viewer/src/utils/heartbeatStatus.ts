export type HeartbeatStatus = 'ONLINE' | 'WARNING' | 'OFFLINE';

export const WARNING_THRESHOLD_MS = 2 * 60 * 60 * 1000;
export const OFFLINE_THRESHOLD_MS = 24 * 60 * 60 * 1000;

/**
 * 最終ハートビートからの経過時間で死活状態を判定する。
 * 2時間以内 → ONLINE、2時間超〜24時間以内 → WARNING、24時間超または未受信 → OFFLINE。
 */
export function evaluateHeartbeatStatus(
  lastHeartbeatAt?: number | null,
  nowMs: number = Date.now(),
): HeartbeatStatus {
  if (lastHeartbeatAt === undefined || lastHeartbeatAt === null) return 'OFFLINE';
  const elapsed = nowMs - lastHeartbeatAt;
  if (elapsed > OFFLINE_THRESHOLD_MS) return 'OFFLINE';
  if (elapsed > WARNING_THRESHOLD_MS) return 'WARNING';
  return 'ONLINE';
}
