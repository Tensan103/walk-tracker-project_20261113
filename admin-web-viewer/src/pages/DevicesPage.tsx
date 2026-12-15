import { useEffect, useMemo, useState } from 'react';
import { authFetch } from '../utils/apiClient';
import { calculateHeartbeatFailureRate, evaluateHeartbeatStatus } from '../utils/heartbeatAnalytics';
import type { BusinessHoursConfig, HeartbeatRecord, HeartbeatStatus } from '../utils/heartbeatAnalytics';
import { loadBusinessHours, saveBusinessHours } from '../utils/businessHoursSettings';
import type { Device } from '../utils/eventProcessing';
import { HeartbeatDetailModal } from '../components/HeartbeatDetailModal';
import { failureRateColor } from '../components/failureRateColor';

type NewForm = { deviceId: string; userName: string; deviceModel: string };
type EditForm = { userName: string; deviceModel: string };

const BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
if (!BASE) console.warn('[DevicesPage] VITE_API_URL is not set. Copy .env.example to .env.local.');
const DEVICES_URL = `${BASE}/devices`;
const HEARTBEATS_URL = `${BASE}/heartbeats?days=31`;
const FAILURE_RATE_DAYS = 7;
const EMPTY_HEARTBEATS: HeartbeatRecord[] = [];

export function DevicesPage() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true); // マウント直後に取得を開始するため true で始める
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // ハートビート履歴と営業時間設定
  const [heartbeats, setHeartbeats] = useState<HeartbeatRecord[]>([]);
  const [heartbeatError, setHeartbeatError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState(() => Date.now()); // 集計の基準時刻
  const [businessHours, setBusinessHours] = useState<BusinessHoursConfig>(() => loadBusinessHours());
  const [detailDeviceId, setDetailDeviceId] = useState<string | null>(null);

  // 新規登録フォーム
  const [newForm, setNewForm] = useState<NewForm>({ deviceId: '', userName: '', deviceModel: '' });

  // 編集中の行
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<EditForm>({ userName: '', deviceModel: '' });

  // ── API ──────────────────────────────────────────────

  /** デバイス一覧とハートビート履歴を並列取得する。履歴の取得失敗時もデバイス一覧は表示する。 */
  const fetchDevices = async () => {
    setLoading(true);
    setError(null);
    setHeartbeatError(null);
    await loadDevices();
  };

  /** 取得本体。state 更新はすべて await の後に行う（effect から同期的に setState しないため） */
  const loadDevices = async () => {
    try {
      const [devicesRes, heartbeatsRes] = await Promise.all([
        authFetch(DEVICES_URL),
        authFetch(HEARTBEATS_URL).catch((e: unknown) => e),
      ]);
      if (!devicesRes.ok) throw new Error(`HTTP ${devicesRes.status}`);
      const data: Device[] = await devicesRes.json();
      setDevices(data.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)));

      if (heartbeatsRes instanceof Response && heartbeatsRes.ok) {
        const body: { heartbeats: HeartbeatRecord[] } = await heartbeatsRes.json();
        setHeartbeats(body.heartbeats);
      } else {
        const reason = heartbeatsRes instanceof Response
          ? `HTTP ${heartbeatsRes.status}`
          : heartbeatsRes instanceof Error ? heartbeatsRes.message : '不明なエラー';
        setHeartbeatError(`ハートビート履歴の取得に失敗しました（${reason}）`);
      }
      setFetchedAt(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : '取得に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  const changeBusinessHours = (next: BusinessHoursConfig) => {
    setBusinessHours(next);
    saveBusinessHours(next);
  };

  // deviceId ごとにグルーピング
  const heartbeatsByDevice = useMemo(() => {
    const map = new Map<string, HeartbeatRecord[]>();
    for (const hb of heartbeats) {
      const list = map.get(hb.deviceId);
      if (list) list.push(hb);
      else map.set(hb.deviceId, [hb]);
    }
    return map;
  }, [heartbeats]);

  // 各デバイスの直近7日の失敗率（営業時間設定の変更で即時再計算）
  const failureRates = useMemo(() => {
    const map = new Map<string, ReturnType<typeof calculateHeartbeatFailureRate>>();
    for (const d of devices) {
      map.set(d.deviceId, calculateHeartbeatFailureRate(heartbeatsByDevice.get(d.deviceId) ?? EMPTY_HEARTBEATS, {
        days: FAILURE_RATE_DAYS,
        businessHours,
        deviceCreatedAt: d.createdAt,
        nowMs: fetchedAt,
      }));
    }
    return map;
  }, [devices, heartbeatsByDevice, businessHours, fetchedAt]);

  const detailDevice = devices.find(d => d.deviceId === detailDeviceId);

  const createDevice = async () => {
    if (!newForm.deviceId.trim()) { alert('デバイスIDを入力してください'); return; }
    setSubmitting(true);
    setError(null);
    try {
      const res = await authFetch(DEVICES_URL, {
        method: 'POST',
        body: JSON.stringify(newForm),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setNewForm({ deviceId: '', userName: '', deviceModel: '' });
      await fetchDevices();
    } catch (e) {
      setError(e instanceof Error ? e.message : '登録に失敗しました');
    } finally {
      setSubmitting(false);
    }
  };

  const updateDevice = async (deviceId: string) => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await authFetch(DEVICES_URL, {
        method: 'PUT',
        body: JSON.stringify({ deviceId, ...editForm }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setEditingId(null);
      await fetchDevices();
    } catch (e) {
      setError(e instanceof Error ? e.message : '更新に失敗しました');
    } finally {
      setSubmitting(false);
    }
  };

  const deleteDevice = async (deviceId: string) => {
    if (!window.confirm(`デバイス「${deviceId}」を削除しますか？`)) return;
    setError(null);
    try {
      const res = await authFetch(`${DEVICES_URL}/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await fetchDevices();
    } catch (e) {
      setError(e instanceof Error ? e.message : '削除に失敗しました');
    }
  };

  const startEdit = (d: Device) => {
    setEditingId(d.deviceId);
    setEditForm({ userName: d.userName ?? '', deviceModel: d.deviceModel ?? '' });
  };

  useEffect(() => { loadDevices(); }, []);

  // ── UI ───────────────────────────────────────────────

  return (
    <div>
      {/* ── 新規登録フォーム ── */}
      <section style={cardStyle}>
        <h3 style={sectionTitleStyle}>新規デバイス登録</h3>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={labelStyle}>
            デバイスID *
            <div style={{ display: 'flex', gap: '4px', marginTop: '4px' }}>
              <input
                style={inputStyle}
                value={newForm.deviceId}
                onChange={e => setNewForm(f => ({ ...f, deviceId: e.target.value }))}
                placeholder="例: EMP-001"
              />
              <button
                style={btnStyle('#757575')}
                onClick={() => setNewForm(f => ({ ...f, deviceId: crypto.randomUUID() }))}
                title="UUIDを自動生成"
              >
                UUID生成
              </button>
            </div>
          </label>
          <label style={labelStyle}>
            ユーザー名
            <input
              style={{ ...inputStyle, marginTop: '4px' }}
              value={newForm.userName}
              onChange={e => setNewForm(f => ({ ...f, userName: e.target.value }))}
              placeholder="例: 田中 太郎"
            />
          </label>
          <label style={labelStyle}>
            端末モデル
            <input
              style={{ ...inputStyle, marginTop: '4px' }}
              value={newForm.deviceModel}
              onChange={e => setNewForm(f => ({ ...f, deviceModel: e.target.value }))}
              placeholder="例: Pixel 7a"
            />
          </label>
          <button
            style={{ ...btnStyle('#1976D2'), height: '36px', alignSelf: 'flex-end', marginBottom: '1px' }}
            onClick={createDevice}
            disabled={submitting}
          >
            {submitting ? '登録中...' : '登録'}
          </button>
        </div>
      </section>

      {/* ── エラーと操作バー ── */}
      {error && <p style={{ color: '#D32F2F', marginBottom: '8px', fontSize: '14px' }}>⚠ エラー: {error}</p>}
      {heartbeatError && <p style={{ color: '#EF6C00', marginBottom: '8px', fontSize: '14px' }}>⚠ {heartbeatError}</p>}
      <BusinessHoursBar value={businessHours} onChange={changeBusinessHours} />
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
        <h3 style={{ margin: 0, fontSize: '15px' }}>デバイス一覧 ({devices.length}件)</h3>
        <button onClick={fetchDevices} style={btnStyle('#1976D2')} disabled={loading}>
          {loading ? '読み込み中...' : '最新データに更新'}
        </button>
        <span style={{ fontSize: '12px', color: '#888' }}>
          取得: {formatJst(fetchedAt)}
        </span>
      </div>

      {/* ── 一覧テーブル ── */}
      <table style={tableStyle}>
        <thead>
          <tr style={{ backgroundColor: '#f5f5f5' }}>
            <th style={thStyle}>デバイスID</th>
            <th style={thStyle}>ユーザー名</th>
            <th style={thStyle}>端末モデル</th>
            <th style={thStyle}>死活状態</th>
            <th style={thStyle}>最終通信日時 (JST)</th>
            <th style={thStyle} title="営業時間内の1時間枠のうち、ハートビートを受信できなかった割合">失敗率（直近{FAILURE_RATE_DAYS}日）</th>
            <th style={thStyle}>登録日時</th>
            <th style={{ ...thStyle, textAlign: 'center' }}>操作</th>
          </tr>
        </thead>
        <tbody>
          {loading && devices.length === 0 && (
            <tr><td colSpan={8} style={{ ...tdStyle, textAlign: 'center', color: '#888' }}>読み込み中...</td></tr>
          )}
          {!loading && devices.length === 0 && !error && (
            <tr><td colSpan={8} style={{ ...tdStyle, textAlign: 'center', color: '#888' }}>デバイスが登録されていません</td></tr>
          )}
          {devices.map((d, i) =>
            editingId === d.deviceId ? (
              // ── 編集行 ──
              <tr key={d.deviceId} style={{ backgroundColor: '#fffde7' }}>
                <td style={tdStyle}>{d.deviceId}</td>
                <td style={tdStyle}>
                  <input
                    style={{ ...inputStyle, width: '100%' }}
                    value={editForm.userName}
                    onChange={e => setEditForm(f => ({ ...f, userName: e.target.value }))}
                  />
                </td>
                <td style={tdStyle}>
                  <input
                    style={{ ...inputStyle, width: '100%' }}
                    value={editForm.deviceModel}
                    onChange={e => setEditForm(f => ({ ...f, deviceModel: e.target.value }))}
                  />
                </td>
                <td style={tdStyle}><HeartbeatBadges device={d} /></td>
                <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>{formatJst(d.lastHeartbeatAt)}</td>
                <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>
                  <FailureRateCell rate={failureRates.get(d.deviceId)} onDetail={() => setDetailDeviceId(d.deviceId)} />
                </td>
                <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>{formatJst(d.createdAt)}</td>
                <td style={{ ...tdStyle, textAlign: 'center', whiteSpace: 'nowrap' }}>
                  <button style={btnStyle('#388E3C')} onClick={() => updateDevice(d.deviceId)} disabled={submitting}>
                    {submitting ? '保存中...' : '保存'}
                  </button>{' '}
                  <button style={btnStyle('#757575')} onClick={() => setEditingId(null)}>キャンセル</button>
                </td>
              </tr>
            ) : (
              // ── 通常行 ──
              <tr key={d.deviceId} style={{ backgroundColor: i % 2 === 0 ? '#fff' : '#fafafa' }}>
                <td style={{ ...tdStyle, fontFamily: 'monospace' }}>{d.deviceId}</td>
                <td style={tdStyle}>{d.userName || '—'}</td>
                <td style={tdStyle}>{d.deviceModel || '—'}</td>
                <td style={tdStyle}><HeartbeatBadges device={d} /></td>
                <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>{formatJst(d.lastHeartbeatAt)}</td>
                <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>
                  <FailureRateCell rate={failureRates.get(d.deviceId)} onDetail={() => setDetailDeviceId(d.deviceId)} />
                </td>
                <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>{formatJst(d.createdAt)}</td>
                <td style={{ ...tdStyle, textAlign: 'center', whiteSpace: 'nowrap' }}>
                  <button style={btnStyle('#1976D2')} onClick={() => startEdit(d)}>編集</button>{' '}
                  <button style={btnStyle('#D32F2F')} onClick={() => deleteDevice(d.deviceId)}>削除</button>
                </td>
              </tr>
            )
          )}
        </tbody>
      </table>

      {detailDevice && (
        <HeartbeatDetailModal
          device={detailDevice}
          heartbeats={heartbeatsByDevice.get(detailDevice.deviceId) ?? EMPTY_HEARTBEATS}
          businessHours={businessHours}
          nowMs={fetchedAt}
          onClose={() => setDetailDeviceId(null)}
        />
      )}
    </div>
  );
}

function FailureRateCell({
  rate,
  onDetail,
}: {
  rate: ReturnType<typeof calculateHeartbeatFailureRate> | undefined;
  onDetail: () => void;
}) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
      {rate && rate.failureRate !== null ? (
        <span
          style={{ fontWeight: 600, color: failureRateColor(rate.failureRate) }}
          title={`未受信 ${rate.missedSlots} / 対象 ${rate.totalSlots} 枠`}
        >
          {rate.failureRate}%
          <span style={{ fontWeight: 400, fontSize: '12px', color: '#888' }}> ({rate.missedSlots}/{rate.totalSlots})</span>
        </span>
      ) : (
        <span style={{ color: '#888' }} title="対象となる営業時間枠がまだありません">-</span>
      )}
      <button style={btnStyle('#00796B')} onClick={onDetail}>詳細</button>
    </span>
  );
}

const HOUR_OPTIONS = Array.from({ length: 25 }, (_, h) => h);

/** 失敗率の集計対象とする営業時間の設定バー。開始 < 終了 になる選択肢だけを出す。 */
function BusinessHoursBar({
  value,
  onChange,
}: {
  value: BusinessHoursConfig;
  onChange: (next: BusinessHoursConfig) => void;
}) {
  return (
    <div style={{ ...cardStyle, padding: '10px 16px', display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap', fontSize: '13px' }}>
      <strong style={{ fontSize: '13px', color: '#333' }}>営業時間設定</strong>
      <label>
        開始{' '}
        <select
          value={value.startHour}
          onChange={e => onChange({ ...value, startHour: Number(e.target.value) })}
        >
          {HOUR_OPTIONS.filter(h => h <= 23 && h < value.endHour).map(h => (
            <option key={h} value={h}>{h}:00</option>
          ))}
        </select>
      </label>
      <label>
        終了{' '}
        <select
          value={value.endHour}
          onChange={e => onChange({ ...value, endHour: Number(e.target.value) })}
        >
          {HOUR_OPTIONS.filter(h => h >= 1 && h > value.startHour).map(h => (
            <option key={h} value={h}>{h}:00</option>
          ))}
        </select>
      </label>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
        <input
          type="checkbox"
          checked={value.excludeWeekends}
          onChange={e => onChange({ ...value, excludeWeekends: e.target.checked })}
        />
        土日を除外する
      </label>
      <span style={{ color: '#888', fontSize: '12px' }}>
        {value.startHour}:00〜{value.endHour - 1}:59 の1時間枠を失敗率の対象とします（JST・この端末のブラウザに保存）
      </span>
    </div>
  );
}

function formatJst(ts: number | undefined): string {
  if (ts === undefined) return '-';
  return new Date(ts).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
}

const STATUS_BADGE: Record<HeartbeatStatus, { label: string; bg: string; color: string }> = {
  ONLINE: { label: '正常', bg: '#E8F5E9', color: '#2E7D32' },
  WARNING: { label: '注意', bg: '#FFF8E1', color: '#F57F17' },
  OFFLINE: { label: '途絶', bg: '#FFEBEE', color: '#C62828' },
};

function HeartbeatBadges({ device }: { device: Device }) {
  const badge = STATUS_BADGE[evaluateHeartbeatStatus(device.lastHeartbeatAt)];
  return (
    <span style={{ display: 'inline-flex', gap: '4px', whiteSpace: 'nowrap' }}>
      <span style={badgeStyle(badge.bg, badge.color)}>{badge.label}</span>
      {device.isMonitoringEnabled === false && (
        <span style={badgeStyle('#ECEFF1', '#546E7A')}>監視OFF</span>
      )}
    </span>
  );
}

// ── スタイル定数 ──────────────────────────────────────

const badgeStyle = (bg: string, color: string): React.CSSProperties => ({
  padding: '2px 8px',
  borderRadius: '10px',
  backgroundColor: bg,
  color,
  border: `1px solid ${color}`,
  fontSize: '12px',
  fontWeight: 600,
});

const cardStyle: React.CSSProperties = {
  border: '1px solid #e0e0e0',
  borderRadius: '6px',
  padding: '16px',
  marginBottom: '16px',
  backgroundColor: '#fafafa',
};
const sectionTitleStyle: React.CSSProperties = {
  margin: '0 0 12px',
  fontSize: '14px',
  fontWeight: 600,
  color: '#333',
};
const labelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  fontSize: '13px',
  color: '#555',
};
const inputStyle: React.CSSProperties = {
  padding: '6px 10px',
  border: '1px solid #ccc',
  borderRadius: '4px',
  fontSize: '13px',
  minWidth: '160px',
};
const tableStyle: React.CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  border: '1px solid #e0e0e0',
  fontSize: '14px',
};
const thStyle: React.CSSProperties = {
  padding: '10px 12px',
  textAlign: 'left',
  borderBottom: '2px solid #e0e0e0',
  fontWeight: 600,
  whiteSpace: 'nowrap',
  backgroundColor: '#f5f5f5',
};
const tdStyle: React.CSSProperties = {
  padding: '10px 12px',
  borderBottom: '1px solid #e0e0e0',
};
const btnStyle = (bg: string): React.CSSProperties => ({
  padding: '5px 12px',
  backgroundColor: bg,
  color: '#fff',
  border: 'none',
  borderRadius: '4px',
  cursor: 'pointer',
  fontSize: '13px',
});
