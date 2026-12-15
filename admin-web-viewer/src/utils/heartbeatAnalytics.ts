/**
 * 生存管理（ハートビート）の集計ロジック。
 * 日付・曜日・時間帯の判定はすべて JST（UTC+9）基準で行い、実行環境のタイムゾーンに依存しない。
 */

// 死活判定はデバイス管理画面と共通のため既存実装を再エクスポートする
export { evaluateHeartbeatStatus, WARNING_THRESHOLD_MS, OFFLINE_THRESHOLD_MS } from './heartbeatStatus';
export type { HeartbeatStatus } from './heartbeatStatus';

export interface HeartbeatRecord {
  deviceId: string;
  timestamp: number;
  isMonitoringEnabled: boolean;
}

export interface BusinessHoursConfig {
  /** 0〜23。この時刻のスロットから対象 */
  startHour: number;
  /** 1〜24。この時刻のスロットは対象外（startHour <= hour < endHour） */
  endHour: number;
  /** true なら JST の土曜・日曜を営業時間外とする */
  excludeWeekends: boolean;
}

export const DEFAULT_BUSINESS_HOURS: BusinessHoursConfig = {
  startHour: 9,
  endHour: 17,
  excludeWeekends: true,
};

export interface FailureRateResult {
  totalSlots: number;
  receivedSlots: number;
  missedSlots: number;
  /** totalSlots が 0 のときは null。それ以外は % を小数第1位で丸めた値 */
  failureRate: number | null;
}

export type HeatmapCellStatus =
  | 'RECEIVED_ON'
  | 'RECEIVED_OFF'
  | 'FUTURE'
  | 'BEFORE_REGISTERED'
  | 'OUT_OF_HOURS'
  | 'MISSED';

export interface HeatmapCell {
  /** JST の時（0〜23） */
  hour: number;
  /** スロット開始時刻（Unix ms） */
  slotStart: number;
  status: HeatmapCellStatus;
}

export interface HeatmapDay {
  /** JST の日付 YYYY-MM-DD */
  date: string;
  /** JST の曜日（0=日曜〜6=土曜） */
  dayOfWeek: number;
  cells: HeatmapCell[];
}

export interface DailyHeartbeatStat {
  date: string;
  isBusinessDay: boolean;
  totalSlots: number;
  receivedSlots: number;
  missedSlots: number;
  successRate: number | null;
  failureRate: number | null;
}

interface AnalyticsOptions {
  businessHours?: BusinessHoursConfig;
  deviceCreatedAt?: number;
  nowMs?: number;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const JST_OFFSET_MS = 9 * HOUR_MS;

/** ts を含む JST 日の 00:00 の Unix ms */
function jstDayStart(ts: number): number {
  return Math.floor((ts + JST_OFFSET_MS) / DAY_MS) * DAY_MS - JST_OFFSET_MS;
}

/** JST の YYYY-MM-DD */
function jstDateString(ts: number): string {
  return new Date(ts + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/** JST の曜日（0=日曜） */
function jstDayOfWeek(ts: number): number {
  return new Date(ts + JST_OFFSET_MS).getUTCDay();
}

/** JST の時（0〜23） */
function jstHour(ts: number): number {
  return new Date(ts + JST_OFFSET_MS).getUTCHours();
}

function roundPercent(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

/** 受信があったスロット開始時刻 → いずれかが監視ON だったか */
function indexBySlot(heartbeats: HeartbeatRecord[]): Map<number, boolean> {
  const slots = new Map<number, boolean>();
  for (const hb of heartbeats) {
    const slotStart = Math.floor(hb.timestamp / HOUR_MS) * HOUR_MS;
    slots.set(slotStart, (slots.get(slotStart) ?? false) || hb.isMonitoringEnabled);
  }
  return slots;
}

type SlotKind = 'FUTURE' | 'BEFORE_REGISTERED' | 'OUT_OF_HOURS' | 'EVALUATED';

/** スロットが分母に入るか（入らないならその理由）を判定する */
function classifySlot(
  slotStart: number,
  businessHours: BusinessHoursConfig,
  deviceCreatedAt: number | undefined,
  nowMs: number,
): SlotKind {
  const slotEnd = slotStart + HOUR_MS; // 排他的終端
  if (slotEnd > nowMs) return 'FUTURE';
  if (deviceCreatedAt !== undefined && slotEnd <= deviceCreatedAt) return 'BEFORE_REGISTERED';
  if (!isBusinessHour(slotStart, businessHours)) return 'OUT_OF_HOURS';
  return 'EVALUATED';
}

function isBusinessDay(ts: number, businessHours: BusinessHoursConfig): boolean {
  if (!businessHours.excludeWeekends) return true;
  const dow = jstDayOfWeek(ts);
  return dow !== 0 && dow !== 6;
}

function isBusinessHour(slotStart: number, businessHours: BusinessHoursConfig): boolean {
  const hour = jstHour(slotStart);
  return (
    isBusinessDay(slotStart, businessHours) &&
    hour >= businessHours.startHour &&
    hour < businessHours.endHour
  );
}

/** dayStart から24スロットを数え上げる */
function countDaySlots(
  dayStart: number,
  receivedSlots: Map<number, boolean>,
  businessHours: BusinessHoursConfig,
  deviceCreatedAt: number | undefined,
  nowMs: number,
): { total: number; received: number } {
  let total = 0;
  let received = 0;
  for (let h = 0; h < 24; h++) {
    const slotStart = dayStart + h * HOUR_MS;
    if (classifySlot(slotStart, businessHours, deviceCreatedAt, nowMs) !== 'EVALUATED') continue;
    total++;
    if (receivedSlots.has(slotStart)) received++;
  }
  return { total, received };
}

/**
 * 今日（JST）を含む直近 days 日間の営業時間スロットについて、受信のなかった割合を計算する。
 * 進行中・未来のスロット、登録前のスロット、営業時間外のスロットは分母から除外する。
 */
export function calculateHeartbeatFailureRate(
  heartbeats: HeartbeatRecord[],
  options: AnalyticsOptions & { days?: number } = {},
): FailureRateResult {
  const {
    days = 7,
    businessHours = DEFAULT_BUSINESS_HOURS,
    deviceCreatedAt,
    nowMs = Date.now(),
  } = options;
  const receivedSlots = indexBySlot(heartbeats);
  const todayStart = jstDayStart(nowMs);

  let total = 0;
  let received = 0;
  for (let d = days - 1; d >= 0; d--) {
    const counts = countDaySlots(todayStart - d * DAY_MS, receivedSlots, businessHours, deviceCreatedAt, nowMs);
    total += counts.total;
    received += counts.received;
  }

  return {
    totalSlots: total,
    receivedSlots: received,
    missedSlots: total - received,
    failureRate: roundPercent(total - received, total),
  };
}

/** 直近7日間（古い日 → 今日）× 24時間のヒートマップ用データを作る。 */
export function buildWeeklyHeatmapData(
  heartbeats: HeartbeatRecord[],
  options: AnalyticsOptions = {},
): HeatmapDay[] {
  const { businessHours = DEFAULT_BUSINESS_HOURS, deviceCreatedAt, nowMs = Date.now() } = options;
  const receivedSlots = indexBySlot(heartbeats);
  const todayStart = jstDayStart(nowMs);

  const result: HeatmapDay[] = [];
  for (let d = 6; d >= 0; d--) {
    const dayStart = todayStart - d * DAY_MS;
    const cells: HeatmapCell[] = [];
    for (let h = 0; h < 24; h++) {
      const slotStart = dayStart + h * HOUR_MS;
      const anyMonitoringOn = receivedSlots.get(slotStart);
      let status: HeatmapCellStatus;
      if (anyMonitoringOn !== undefined) {
        status = anyMonitoringOn ? 'RECEIVED_ON' : 'RECEIVED_OFF';
      } else {
        const kind = classifySlot(slotStart, businessHours, deviceCreatedAt, nowMs);
        status = kind === 'EVALUATED' ? 'MISSED' : kind;
      }
      cells.push({ hour: h, slotStart, status });
    }
    result.push({ date: jstDateString(dayStart), dayOfWeek: jstDayOfWeek(dayStart), cells });
  }
  return result;
}

/** 過去 days 日間（古い日 → 今日）の日別成功率・失敗率を作る。 */
export function buildMonthlyDailyStats(
  heartbeats: HeartbeatRecord[],
  options: AnalyticsOptions & { days?: number } = {},
): DailyHeartbeatStat[] {
  const {
    days = 30,
    businessHours = DEFAULT_BUSINESS_HOURS,
    deviceCreatedAt,
    nowMs = Date.now(),
  } = options;
  const receivedSlots = indexBySlot(heartbeats);
  const todayStart = jstDayStart(nowMs);

  const result: DailyHeartbeatStat[] = [];
  for (let d = days - 1; d >= 0; d--) {
    const dayStart = todayStart - d * DAY_MS;
    const { total, received } = countDaySlots(dayStart, receivedSlots, businessHours, deviceCreatedAt, nowMs);
    result.push({
      date: jstDateString(dayStart),
      isBusinessDay: isBusinessDay(dayStart, businessHours),
      totalSlots: total,
      receivedSlots: received,
      missedSlots: total - received,
      successRate: roundPercent(received, total),
      failureRate: roundPercent(total - received, total),
    });
  }
  return result;
}
