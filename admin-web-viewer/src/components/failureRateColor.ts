/** 失敗率の表示色（10%未満: 緑 / 30%未満: 橙 / それ以上: 赤 / 対象枠なし: 灰） */
export function failureRateColor(rate: number | null): string {
  if (rate === null) return '#888';
  if (rate < 10) return '#2E7D32';
  if (rate < 30) return '#EF6C00';
  return '#C62828';
}
