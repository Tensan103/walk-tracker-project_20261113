import { useEffect, useMemo } from 'react';
import {
  buildMonthlyDailyStats,
  buildWeeklyHeatmapData,
  calculateHeartbeatFailureRate,
} from '../utils/heartbeatAnalytics';
import type {
  BusinessHoursConfig,
  DailyHeartbeatStat,
  HeartbeatRecord,
  HeatmapCellStatus,
} from '../utils/heartbeatAnalytics';
import type { Device } from '../utils/eventProcessing';
import { failureRateColor } from './failureRateColor';

type Props = {
  device: Device;
  heartbeats: HeartbeatRecord[];
  businessHours: BusinessHoursConfig;
  /** 集計の基準時刻（データ取得時刻） */
  nowMs: number;
  onClose: () => void;
};

const CELL_STYLE: Record<HeatmapCellStatus, { bg: string; label: string }> = {
  RECEIVED_ON: { bg: '#43A047', label: '受信（監視ON）' },
  RECEIVED_OFF: { bg: '#FBC02D', label: '受信（監視OFF）' },
  MISSED: { bg: '#E53935', label: '未受信' },
  OUT_OF_HOURS: { bg: '#BDBDBD', label: '営業時間外' },
  BEFORE_REGISTERED: { bg: '#EEEEEE', label: '登録前' },
  FUTURE: { bg: '#F5F5F5', label: '未到来' },
};

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

export function HeartbeatDetailModal({ device, heartbeats, businessHours, nowMs, onClose }: Props) {
  const createdAt = device.createdAt;
  const weekly = useMemo(
    () => buildWeeklyHeatmapData(heartbeats, { businessHours, deviceCreatedAt: createdAt, nowMs }),
    [heartbeats, businessHours, createdAt, nowMs],
  );
  const monthly = useMemo(
    () => buildMonthlyDailyStats(heartbeats, { businessHours, deviceCreatedAt: createdAt, nowMs }),
    [heartbeats, businessHours, createdAt, nowMs],
  );
  const weekRate = calculateHeartbeatFailureRate(heartbeats, { businessHours, deviceCreatedAt: createdAt, nowMs, days: 7 });
  const monthRate = calculateHeartbeatFailureRate(heartbeats, { businessHours, deviceCreatedAt: createdAt, nowMs, days: 30 });

  // Esc キーで閉じる
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div style={backdropStyle} onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="hb-modal-title"
        style={modalStyle}
        onClick={e => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <h3 id="hb-modal-title" style={{ margin: 0, fontSize: '16px' }}>
              生存報告の詳細: {device.userName || '未登録'}
            </h3>
            <div style={{ fontSize: '12px', color: '#666', marginTop: '4px', fontFamily: 'monospace' }}>
              {device.deviceId}
            </div>
            <div style={{ fontSize: '12px', color: '#666', marginTop: '4px' }}>
              営業時間 {businessHours.startHour}:00〜{businessHours.endHour}:00
              {businessHours.excludeWeekends ? '（土日除外）' : '（土日含む）'}
            </div>
          </div>
          <button onClick={onClose} style={closeBtnStyle} aria-label="閉じる">×</button>
        </div>

        <div style={{ display: 'flex', gap: '12px', margin: '16px 0' }}>
          <RateSummary title="直近7日の失敗率" rate={weekRate} />
          <RateSummary title="直近30日の失敗率" rate={monthRate} />
        </div>

        {/* ── 過去1週間ヒートマップ ── */}
        <h4 style={subTitleStyle}>過去1週間（1時間ごと）</h4>
        <div style={{ overflowX: 'auto' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '84px repeat(24, minmax(18px, 1fr))', gap: '2px', minWidth: '560px' }}>
            <div />
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} style={{ fontSize: '10px', color: '#888', textAlign: 'center' }}>
                {h % 3 === 0 ? h : ''}
              </div>
            ))}
            {weekly.map(day => (
              <HeatmapRow key={day.date} date={day.date} dayOfWeek={day.dayOfWeek} cells={day.cells} />
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', margin: '8px 0 20px', fontSize: '12px', color: '#555' }}>
          {(Object.keys(CELL_STYLE) as HeatmapCellStatus[]).map(s => (
            <span key={s} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ ...swatchStyle, backgroundColor: CELL_STYLE[s].bg }} />
              {CELL_STYLE[s].label}
            </span>
          ))}
        </div>

        {/* ── 過去1か月の日別棒グラフ ── */}
        <h4 style={subTitleStyle}>過去30日（日別の成功率）</h4>
        <DailyBarChart stats={monthly} />
      </div>
    </div>
  );
}

function RateSummary({ title, rate }: { title: string; rate: ReturnType<typeof calculateHeartbeatFailureRate> }) {
  return (
    <div style={{ flex: 1, border: '1px solid #e0e0e0', borderRadius: '6px', padding: '10px 12px' }}>
      <div style={{ fontSize: '12px', color: '#666' }}>{title}</div>
      <div style={{ fontSize: '22px', fontWeight: 700, color: failureRateColor(rate.failureRate) }}>
        {rate.failureRate === null ? '-' : `${rate.failureRate}%`}
      </div>
      <div style={{ fontSize: '12px', color: '#888' }}>
        未受信 {rate.missedSlots} / 対象 {rate.totalSlots} 枠
      </div>
    </div>
  );
}

function HeatmapRow({ date, dayOfWeek, cells }: ReturnType<typeof buildWeeklyHeatmapData>[number]) {
  const weekend = dayOfWeek === 0 || dayOfWeek === 6;
  return (
    <>
      <div style={{ fontSize: '12px', color: weekend ? '#C62828' : '#333', whiteSpace: 'nowrap', alignSelf: 'center' }}>
        {date.slice(5).replace('-', '/')}（{WEEKDAYS[dayOfWeek]}）
      </div>
      {cells.map(c => (
        <div
          key={c.hour}
          title={`${date} ${c.hour}:00〜${c.hour}:59 ${CELL_STYLE[c.status].label}`}
          style={{ height: '18px', borderRadius: '2px', backgroundColor: CELL_STYLE[c.status].bg }}
        />
      ))}
    </>
  );
}

function DailyBarChart({ stats }: { stats: DailyHeartbeatStat[] }) {
  const CHART_HEIGHT = 140;
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ display: 'flex', gap: '8px', minWidth: '560px' }}>
        {/* Y軸 */}
        <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', height: `${CHART_HEIGHT}px`, fontSize: '10px', color: '#888', textAlign: 'right' }}>
          <span>100%</span><span>50%</span><span>0%</span>
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: '2px', height: `${CHART_HEIGHT}px`, borderBottom: '1px solid #ccc', borderTop: '1px dashed #eee' }}>
            {stats.map(s => (
              <div
                key={s.date}
                title={
                  s.successRate === null
                    ? `${s.date} 対象枠なし${s.isBusinessDay ? '' : '（休業日）'}`
                    : `${s.date} 成功率 ${s.successRate}%（受信 ${s.receivedSlots} / 対象 ${s.totalSlots} 枠）`
                }
                style={{ flex: 1, height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}
              >
                {s.successRate === null ? (
                  <div style={{ height: '4px', backgroundColor: '#E0E0E0' }} />
                ) : (
                  <>
                    <div style={{ height: `${100 - s.successRate}%`, backgroundColor: '#FFCDD2' }} />
                    <div style={{ height: `${s.successRate}%`, backgroundColor: '#43A047' }} />
                  </>
                )}
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: '2px', marginTop: '2px' }}>
            {stats.map((s, i) => (
              <div key={s.date} style={{ flex: 1, fontSize: '10px', color: '#888', textAlign: 'center', whiteSpace: 'nowrap' }}>
                {i % 5 === 0 || i === stats.length - 1 ? s.date.slice(5).replace('-', '/') : ''}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: '12px', marginTop: '8px', fontSize: '12px', color: '#555' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><span style={{ ...swatchStyle, backgroundColor: '#43A047' }} />受信成功</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><span style={{ ...swatchStyle, backgroundColor: '#FFCDD2' }} />未受信</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><span style={{ ...swatchStyle, backgroundColor: '#E0E0E0' }} />対象枠なし（休業日・登録前）</span>
      </div>
    </div>
  );
}

// ── スタイル定数 ──────────────────────────────────────

const backdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  backgroundColor: 'rgba(0,0,0,0.4)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 1000,
  padding: '16px',
};
const modalStyle: React.CSSProperties = {
  backgroundColor: '#fff',
  borderRadius: '8px',
  padding: '20px',
  width: 'min(860px, 100%)',
  maxHeight: '90vh',
  overflowY: 'auto',
  boxShadow: '0 8px 24px rgba(0,0,0,0.2)',
  textAlign: 'left',
};
const closeBtnStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  fontSize: '22px',
  lineHeight: 1,
  cursor: 'pointer',
  color: '#666',
};
const subTitleStyle: React.CSSProperties = {
  margin: '0 0 8px',
  fontSize: '14px',
  fontWeight: 600,
  color: '#333',
};
const swatchStyle: React.CSSProperties = {
  display: 'inline-block',
  width: '12px',
  height: '12px',
  borderRadius: '2px',
  border: '1px solid #ddd',
};
