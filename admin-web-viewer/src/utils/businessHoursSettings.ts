import { DEFAULT_BUSINESS_HOURS } from './heartbeatAnalytics';
import type { BusinessHoursConfig } from './heartbeatAnalytics';

export const BUSINESS_HOURS_STORAGE_KEY = 'walk_tracker_business_hours';

/** 値が妥当な営業時間設定か（0 <= start < end <= 24 の整数、excludeWeekends が boolean） */
export function isValidBusinessHours(value: unknown): value is BusinessHoursConfig {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    Number.isInteger(v.startHour) &&
    Number.isInteger(v.endHour) &&
    typeof v.excludeWeekends === 'boolean' &&
    (v.startHour as number) >= 0 &&
    (v.endHour as number) <= 24 &&
    (v.startHour as number) < (v.endHour as number)
  );
}

/** JSON 文字列を営業時間設定として解釈する。未保存・壊れた値・不正値はデフォルトに戻す。 */
export function parseBusinessHours(raw: string | null): BusinessHoursConfig {
  if (raw === null) return DEFAULT_BUSINESS_HOURS;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isValidBusinessHours(parsed)) return DEFAULT_BUSINESS_HOURS;
    return { startHour: parsed.startHour, endHour: parsed.endHour, excludeWeekends: parsed.excludeWeekends };
  } catch {
    return DEFAULT_BUSINESS_HOURS;
  }
}

export function loadBusinessHours(storage: Storage = window.localStorage): BusinessHoursConfig {
  try {
    return parseBusinessHours(storage.getItem(BUSINESS_HOURS_STORAGE_KEY));
  } catch {
    // プライベートモード等で localStorage が使えない場合
    return DEFAULT_BUSINESS_HOURS;
  }
}

export function saveBusinessHours(config: BusinessHoursConfig, storage: Storage = window.localStorage): void {
  try {
    storage.setItem(BUSINESS_HOURS_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // 保存できなくても画面上の設定は有効なので無視する
  }
}
