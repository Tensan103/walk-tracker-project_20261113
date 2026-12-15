import { describe, expect, it } from 'vitest';
import { DEFAULT_BUSINESS_HOURS } from './heartbeatAnalytics';
import {
  BUSINESS_HOURS_STORAGE_KEY,
  isValidBusinessHours,
  loadBusinessHours,
  parseBusinessHours,
  saveBusinessHours,
} from './businessHoursSettings';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => { map.delete(k); },
    setItem: (k, v) => { map.set(k, v); },
  };
}

describe('isValidBusinessHours', () => {
  it('0 <= start < end <= 24 の整数のみ有効', () => {
    expect(isValidBusinessHours({ startHour: 0, endHour: 24, excludeWeekends: false })).toBe(true);
    expect(isValidBusinessHours({ startHour: 9, endHour: 9, excludeWeekends: true })).toBe(false);
    expect(isValidBusinessHours({ startHour: 10, endHour: 9, excludeWeekends: true })).toBe(false);
    expect(isValidBusinessHours({ startHour: -1, endHour: 9, excludeWeekends: true })).toBe(false);
    expect(isValidBusinessHours({ startHour: 9, endHour: 25, excludeWeekends: true })).toBe(false);
    expect(isValidBusinessHours({ startHour: 9.5, endHour: 17, excludeWeekends: true })).toBe(false);
    expect(isValidBusinessHours({ startHour: '9', endHour: 17, excludeWeekends: true })).toBe(false);
    expect(isValidBusinessHours({ startHour: 9, endHour: 17, excludeWeekends: 'yes' })).toBe(false);
    expect(isValidBusinessHours(null)).toBe(false);
  });
});

describe('parseBusinessHours', () => {
  it('未保存・壊れたJSON・不正値はデフォルトに戻す', () => {
    expect(parseBusinessHours(null)).toEqual(DEFAULT_BUSINESS_HOURS);
    expect(parseBusinessHours('{broken')).toEqual(DEFAULT_BUSINESS_HOURS);
    expect(parseBusinessHours('{"startHour":17,"endHour":9,"excludeWeekends":true}')).toEqual(DEFAULT_BUSINESS_HOURS);
  });

  it('妥当な値はそのまま使い、余計なキーは落とす', () => {
    expect(parseBusinessHours('{"startHour":8,"endHour":20,"excludeWeekends":false,"extra":1}')).toEqual({
      startHour: 8,
      endHour: 20,
      excludeWeekends: false,
    });
  });
});

describe('load / save', () => {
  it('保存した値を読み戻せる', () => {
    const storage = memoryStorage();
    expect(loadBusinessHours(storage)).toEqual(DEFAULT_BUSINESS_HOURS);
    saveBusinessHours({ startHour: 7, endHour: 22, excludeWeekends: false }, storage);
    expect(storage.getItem(BUSINESS_HOURS_STORAGE_KEY)).toBe('{"startHour":7,"endHour":22,"excludeWeekends":false}');
    expect(loadBusinessHours(storage)).toEqual({ startHour: 7, endHour: 22, excludeWeekends: false });
  });
});
