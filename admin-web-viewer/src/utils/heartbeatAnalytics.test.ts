import { describe, expect, it } from 'vitest';
import {
  buildMonthlyDailyStats,
  buildWeeklyHeatmapData,
  calculateHeartbeatFailureRate,
  DEFAULT_BUSINESS_HOURS,
  evaluateHeartbeatStatus,
} from './heartbeatAnalytics';
import type { BusinessHoursConfig, HeartbeatRecord } from './heartbeatAnalytics';

const HOUR = 60 * 60 * 1000;

/** JST の日時を Unix ms に変換する（月は 1 始まり） */
function jst(y: number, m: number, d: number, h = 0, mi = 0, s = 0, ms = 0): number {
  return Date.UTC(y, m - 1, d, h - 9, mi, s, ms);
}

function hb(timestamp: number, isMonitoringEnabled = true): HeartbeatRecord {
  return { deviceId: 'dev-1', timestamp, isMonitoringEnabled };
}

// 2026-12-12(土) 2026-12-13(日) 2026-12-14(月) 2026-12-15(火) 2026-12-16(水)
const ALL_DAY: BusinessHoursConfig = { startHour: 0, endHour: 24, excludeWeekends: false };

describe('evaluateHeartbeatStatus', () => {
  const now = jst(2026, 12, 16, 12);

  it('未受信（undefined / null）は OFFLINE', () => {
    expect(evaluateHeartbeatStatus(undefined, now)).toBe('OFFLINE');
    expect(evaluateHeartbeatStatus(null, now)).toBe('OFFLINE');
  });

  it('2時間ちょうどは ONLINE、2時間1msは WARNING', () => {
    expect(evaluateHeartbeatStatus(now - 2 * HOUR, now)).toBe('ONLINE');
    expect(evaluateHeartbeatStatus(now - 2 * HOUR - 1, now)).toBe('WARNING');
  });

  it('24時間ちょうどは WARNING、24時間1msは OFFLINE', () => {
    expect(evaluateHeartbeatStatus(now - 24 * HOUR, now)).toBe('WARNING');
    expect(evaluateHeartbeatStatus(now - 24 * HOUR - 1, now)).toBe('OFFLINE');
  });
});

describe('calculateHeartbeatFailureRate', () => {
  it('デフォルトは直近7日・9〜17時・土日除外', () => {
    // 水曜 18:00 時点: 10(木)〜16(水) のうち平日5日 × 8スロット
    const result = calculateHeartbeatFailureRate([], { nowMs: jst(2026, 12, 16, 18) });
    expect(result).toEqual({ totalSlots: 40, receivedSlots: 0, missedSlots: 40, failureRate: 100 });
  });

  it('JST 00:00（UTC 15:00）を日付境界として扱う', () => {
    const now = jst(2026, 12, 16, 2); // 水曜 02:00 JST
    const heartbeats = [
      hb(Date.UTC(2026, 11, 15, 15, 0, 0, 0)), // = JST 12/16 00:00:00.000 → 今日の 0 時枠
      hb(Date.UTC(2026, 11, 15, 14, 59, 59, 999)), // = JST 12/15 23:59:59.999 → 期間外
    ];
    const result = calculateHeartbeatFailureRate(heartbeats, {
      days: 1,
      businessHours: ALL_DAY,
      nowMs: now,
    });
    expect(result.totalSlots).toBe(2); // 0 時枠と 1 時枠
    expect(result.receivedSlots).toBe(1);
    expect(result.failureRate).toBe(50);
  });

  it('営業時間 9:00 と 17:00 の境界', () => {
    const heartbeats = [
      hb(jst(2026, 12, 16, 8, 59, 59, 999)), // 8 時枠 → 営業時間外
      hb(jst(2026, 12, 16, 9, 0)), // 9 時枠 → 対象
      hb(jst(2026, 12, 16, 16, 59, 59, 999)), // 16 時枠 → 対象
      hb(jst(2026, 12, 16, 17, 0)), // 17 時枠 → 営業時間外
    ];
    const result = calculateHeartbeatFailureRate(heartbeats, {
      days: 1,
      nowMs: jst(2026, 12, 16, 18),
    });
    expect(result).toEqual({ totalSlots: 8, receivedSlots: 2, missedSlots: 6, failureRate: 75 });
  });

  it('同一スロット内の複数受信は1回として数える', () => {
    const heartbeats = [
      hb(jst(2026, 12, 16, 10, 0)),
      hb(jst(2026, 12, 16, 10, 30)),
      hb(jst(2026, 12, 16, 10, 59, 59, 999)),
    ];
    const result = calculateHeartbeatFailureRate(heartbeats, {
      days: 1,
      nowMs: jst(2026, 12, 16, 18),
    });
    expect(result.receivedSlots).toBe(1);
    expect(result.missedSlots).toBe(7);
    expect(result.failureRate).toBe(87.5);
  });

  it('土日除外の切り替え', () => {
    const now = jst(2026, 12, 14, 0, 0); // 月曜 00:00 → 土日の2日分が評価対象
    const heartbeats = [hb(jst(2026, 12, 12, 10, 0))]; // 土曜 10 時
    const excluded = calculateHeartbeatFailureRate(heartbeats, { days: 3, nowMs: now });
    expect(excluded).toEqual({ totalSlots: 0, receivedSlots: 0, missedSlots: 0, failureRate: null });

    const included = calculateHeartbeatFailureRate(heartbeats, {
      days: 3,
      nowMs: now,
      businessHours: { ...DEFAULT_BUSINESS_HOURS, excludeWeekends: false },
    });
    expect(included).toEqual({ totalSlots: 16, receivedSlots: 1, missedSlots: 15, failureRate: 93.8 });
  });

  it('進行中・未来の時間枠は分母から除外する', () => {
    const heartbeats = [hb(jst(2026, 12, 16, 10, 5))]; // 進行中の 10 時枠での受信
    const at1020 = calculateHeartbeatFailureRate(heartbeats, { days: 1, nowMs: jst(2026, 12, 16, 10, 20) });
    expect(at1020).toEqual({ totalSlots: 1, receivedSlots: 0, missedSlots: 1, failureRate: 100 });

    // 10:00:00.000 ちょうどなら 9 時枠は確定済み
    const at1000 = calculateHeartbeatFailureRate([], { days: 1, nowMs: jst(2026, 12, 16, 10) });
    expect(at1000.totalSlots).toBe(1);

    const before0959 = calculateHeartbeatFailureRate([], {
      days: 1,
      nowMs: jst(2026, 12, 16, 9, 59, 59, 999),
    });
    expect(before0959.totalSlots).toBe(0);
  });

  it('登録前の枠は除外し、登録直後（分母0）は failureRate が null', () => {
    const createdAt = jst(2026, 12, 16, 10, 20);
    const later = calculateHeartbeatFailureRate([], {
      deviceCreatedAt: createdAt,
      nowMs: jst(2026, 12, 16, 15, 30),
    });
    // 登録時刻を含む 10 時枠から 14 時枠まで（過去日はすべて登録前）
    expect(later.totalSlots).toBe(5);

    const justAfter = calculateHeartbeatFailureRate([], {
      deviceCreatedAt: createdAt,
      nowMs: jst(2026, 12, 16, 10, 30),
    });
    expect(justAfter).toEqual({ totalSlots: 0, receivedSlots: 0, missedSlots: 0, failureRate: null });
  });
});

describe('buildWeeklyHeatmapData', () => {
  const now = jst(2026, 12, 16, 12, 30); // 水曜 12:30

  it('古い日付から今日まで 7日 × 24セルを生成する', () => {
    const days = buildWeeklyHeatmapData([], { nowMs: now });
    expect(days).toHaveLength(7);
    expect(days.map((d) => d.date)).toEqual([
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
    ]);
    expect(days.map((d) => d.dayOfWeek)).toEqual([4, 5, 6, 0, 1, 2, 3]);
    days.forEach((d) => {
      expect(d.cells).toHaveLength(24);
      expect(d.cells.map((c) => c.hour)).toEqual([...Array(24).keys()]);
    });
  });

  it('各セルの状態を優先順位どおりに判定する', () => {
    const heartbeats = [
      hb(jst(2026, 12, 16, 9, 10), true),
      hb(jst(2026, 12, 16, 10, 10), false),
      hb(jst(2026, 12, 16, 11, 5), false),
      hb(jst(2026, 12, 16, 11, 40), true), // OFF と ON が混在 → ON
      hb(jst(2026, 12, 16, 7, 0), true), // 営業時間外でも受信があれば RECEIVED
      hb(jst(2026, 12, 16, 12, 10), true), // 進行中の枠でも受信があれば RECEIVED
    ];
    const today = buildWeeklyHeatmapData(heartbeats, { nowMs: now })[6].cells;
    expect(today[9].status).toBe('RECEIVED_ON');
    expect(today[10].status).toBe('RECEIVED_OFF');
    expect(today[11].status).toBe('RECEIVED_ON');
    expect(today[7].status).toBe('RECEIVED_ON');
    expect(today[12].status).toBe('RECEIVED_ON');
    expect(today[13].status).toBe('FUTURE');
    expect(today[23].status).toBe('FUTURE');
    expect(today[8].status).toBe('OUT_OF_HOURS');
    expect(today[3].status).toBe('OUT_OF_HOURS');
  });

  it('未受信の営業時間枠は MISSED、土日は OUT_OF_HOURS、登録前は BEFORE_REGISTERED', () => {
    const days = buildWeeklyHeatmapData([], {
      nowMs: now,
      deviceCreatedAt: jst(2026, 12, 14, 0, 0), // 月曜登録
    });
    expect(days[0].cells[9].status).toBe('BEFORE_REGISTERED'); // 木曜
    expect(days[2].cells[9].status).toBe('BEFORE_REGISTERED'); // 土曜（登録前が優先）
    expect(days[4].cells[9].status).toBe('MISSED'); // 月曜
    expect(days[4].cells[16].status).toBe('MISSED');
    expect(days[4].cells[17].status).toBe('OUT_OF_HOURS');

    const noRegistration = buildWeeklyHeatmapData([], { nowMs: now });
    expect(noRegistration[2].cells[10].status).toBe('OUT_OF_HOURS'); // 土曜
    expect(noRegistration[3].cells[10].status).toBe('OUT_OF_HOURS'); // 日曜
    expect(noRegistration[0].cells[10].status).toBe('MISSED'); // 木曜
  });
});

describe('buildMonthlyDailyStats', () => {
  const now = jst(2026, 12, 16, 18); // 水曜 18:00

  it('デフォルトで30日分（古い日付 → 今日）を返す', () => {
    const stats = buildMonthlyDailyStats([], { nowMs: now });
    expect(stats).toHaveLength(30);
    expect(stats[0].date).toBe('2026-11-17');
    expect(stats[29].date).toBe('2026-12-16');
  });

  it('日別の成功率・失敗率を計算する', () => {
    const heartbeats = [9, 10, 11, 12, 13, 14].map((h) => hb(jst(2026, 12, 15, h, 30)));
    const stats = buildMonthlyDailyStats(heartbeats, { nowMs: now });
    const tuesday = stats.find((s) => s.date === '2026-12-15');
    expect(tuesday).toEqual({
      date: '2026-12-15',
      isBusinessDay: true,
      totalSlots: 8,
      receivedSlots: 6,
      missedSlots: 2,
      successRate: 75,
      failureRate: 25,
    });
  });

  it('休業日など分母0の日は successRate / failureRate が null', () => {
    const stats = buildMonthlyDailyStats([hb(jst(2026, 12, 13, 10, 0))], { nowMs: now });
    const sunday = stats.find((s) => s.date === '2026-12-13');
    expect(sunday).toEqual({
      date: '2026-12-13',
      isBusinessDay: false,
      totalSlots: 0,
      receivedSlots: 0,
      missedSlots: 0,
      successRate: null,
      failureRate: null,
    });

    const registeredToday = buildMonthlyDailyStats([], {
      nowMs: now,
      deviceCreatedAt: jst(2026, 12, 16, 9, 0),
    });
    expect(registeredToday[28].totalSlots).toBe(0);
    expect(registeredToday[28].failureRate).toBeNull();
    expect(registeredToday[29].totalSlots).toBe(8);
  });
});
