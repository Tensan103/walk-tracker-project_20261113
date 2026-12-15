import { useEffect, useMemo, useState } from 'react';
import L from 'leaflet';
import { MapContainer, Marker, Popup, TileLayer, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
// Vite のビルドでピン画像が 404 にならないよう、画像を明示的に import してバンドルに含める
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';
import { authFetch } from '../utils/apiClient';
import {
  filterLocatedEvents,
  formatDuration,
  isWithinJstDateRange,
  pairWalkEvents,
} from '../utils/eventProcessing';
import type { LocatedWalkEvent, WalkEvent } from '../utils/eventProcessing';

const _base = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
if (!_base) console.warn('[MapScreen] VITE_API_URL is not set. Copy .env.example to .env.local.');
const EVENTS_URL = `${_base}/events`;

const DEFAULT_CENTER: L.LatLngTuple = [35.681236, 139.767125]; // 東京駅
const DEFAULT_ZOOM = 12;
const SINGLE_PIN_ZOOM = 16;

const markerIconDefault = L.icon({
  iconUrl: markerIcon,
  iconRetinaUrl: markerIcon2x,
  shadowUrl: markerShadow,
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  tooltipAnchor: [16, -28],
  shadowSize: [41, 41],
});

function formatJst(ts: number): string {
  return new Date(ts).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
}

/** 表示対象のピンが変わるたびに表示範囲を合わせる */
function FitBounds({ events }: { events: LocatedWalkEvent[] }) {
  const map = useMap();
  useEffect(() => {
    if (events.length === 0) {
      map.setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    } else if (events.length === 1) {
      map.setView([events[0].latitude, events[0].longitude], SINGLE_PIN_ZOOM);
    } else {
      const bounds = L.latLngBounds(events.map(ev => [ev.latitude, ev.longitude] as L.LatLngTuple));
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: SINGLE_PIN_ZOOM });
    }
  }, [map, events]);
  return null;
}

export function MapScreen() {
  const [events, setEvents] = useState<WalkEvent[]>([]);
  const [loading, setLoading] = useState(true); // マウント直後に取得を開始するため true で始める
  const [error, setError] = useState<string | null>(null);

  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [deviceModelFilter, setDeviceModelFilter] = useState('');
  const [userNameFilter, setUserNameFilter] = useState('');

  /** 「最新データに更新」ボタン用: 読み込み表示を出してから取得する */
  const fetchEvents = async () => {
    setLoading(true);
    setError(null);
    await loadEvents();
  };

  /** 取得本体。state 更新はすべて await の後に行う（effect から同期的に setState しないため） */
  const loadEvents = async () => {
    try {
      const res = await authFetch(EVENTS_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: WalkEvent[] = await res.json();
      setEvents(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : '取得に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadEvents(); }, []);

  const paired = useMemo(() => pairWalkEvents(events), [events]);

  // タイムライン画面と同じ条件で絞り込む
  const filtered = useMemo(() => paired.filter(ev => {
    if (!isWithinJstDateRange(ev.detectTimestamp, startDate || undefined, endDate || undefined)) return false;
    if (deviceModelFilter && !ev.deviceModel.toLowerCase().includes(deviceModelFilter.toLowerCase())) return false;
    if (userNameFilter && !ev.userName.toLowerCase().includes(userNameFilter.toLowerCase())) return false;
    return true;
  }), [paired, startDate, endDate, deviceModelFilter, userNameFilter]);

  const located = useMemo(() => filterLocatedEvents(filtered), [filtered]);

  const clearFilters = () => {
    setStartDate('');
    setEndDate('');
    setDeviceModelFilter('');
    setUserNameFilter('');
  };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px' }}>
        <h2 style={{ margin: 0, fontSize: '16px' }}>マップ</h2>
        <button onClick={fetchEvents} style={btnStyle('#1976D2')} disabled={loading}>
          {loading ? '読み込み中...' : '最新データに更新'}
        </button>
      </div>

      <div style={filterBarStyle}>
        <label style={labelStyle}>
          開始日
          <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} style={inputStyle} />
        </label>
        <span style={{ color: '#666', fontSize: '13px', paddingBottom: '5px' }}>〜</span>
        <label style={labelStyle}>
          終了日
          <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} style={inputStyle} />
        </label>
        <label style={labelStyle}>
          デバイス名
          <input type="text" value={deviceModelFilter} onChange={e => setDeviceModelFilter(e.target.value)} placeholder="部分一致" style={{ ...inputStyle, width: '120px' }} />
        </label>
        <label style={labelStyle}>
          ユーザー名
          <input type="text" value={userNameFilter} onChange={e => setUserNameFilter(e.target.value)} placeholder="部分一致" style={{ ...inputStyle, width: '120px' }} />
        </label>
        <button onClick={clearFilters} style={{ ...btnStyle('#757575'), marginBottom: '1px' }}>クリア</button>
      </div>

      {error && <p style={{ color: '#D32F2F', marginBottom: '8px' }}>⚠ エラー: {error}</p>}

      <p style={{ margin: '0 0 8px', fontSize: '14px', color: '#333' }}>
        位置情報あり: <strong>{located.length}</strong>件 / 絞り込み結果: <strong>{filtered.length}</strong>件
        {filtered.length > located.length && (
          <span style={{ color: '#888', fontSize: '12px', marginLeft: '8px' }}>
            （位置情報なし {filtered.length - located.length}件は地図に表示されません）
          </span>
        )}
      </p>

      <MapContainer
        center={DEFAULT_CENTER}
        zoom={DEFAULT_ZOOM}
        style={{ height: '65vh', minHeight: '400px', width: '100%', borderRadius: '6px', border: '1px solid #e0e0e0' }}
      >
        <TileLayer
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        />
        <FitBounds events={located} />
        {located.map(ev => (
          <Marker
            key={`${ev.deviceId}-${ev.detectTimestamp}`}
            position={[ev.latitude, ev.longitude]}
            icon={markerIconDefault}
          >
            <Popup>
              <div style={{ fontSize: '13px', lineHeight: 1.6 }}>
                <div><strong>検知日時:</strong> {formatJst(ev.detectTimestamp)}</div>
                <div><strong>ユーザー名:</strong> {ev.userName || '未登録'}</div>
                <div><strong>デバイス名:</strong> {ev.deviceModel || '-'}</div>
                <div><strong>継続時間:</strong> {formatDuration(ev.durationMs)}</div>
                {ev.accuracy !== undefined && (
                  <div><strong>精度:</strong> 約±{Math.round(ev.accuracy)}m</div>
                )}
              </div>
            </Popup>
          </Marker>
        ))}
      </MapContainer>
    </div>
  );
}

// ── スタイル定数（タイムライン画面と揃える） ──────────────

const filterBarStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  alignItems: 'flex-end',
  marginBottom: '12px',
  padding: '10px',
  backgroundColor: '#f9f9f9',
  borderRadius: '6px',
  border: '1px solid #e0e0e0',
};
const btnStyle = (bg: string): React.CSSProperties => ({
  padding: '6px 14px',
  backgroundColor: bg,
  color: '#fff',
  border: 'none',
  borderRadius: '4px',
  cursor: 'pointer',
  fontSize: '13px',
});
const labelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '3px',
  fontSize: '12px',
  color: '#555',
};
const inputStyle: React.CSSProperties = {
  padding: '5px 8px',
  border: '1px solid #ccc',
  borderRadius: '4px',
  fontSize: '13px',
};
