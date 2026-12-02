/**
 * NASA FIRMS Area API integration.
 * NASA acquisition timestamps are UTC; the UI converts them to Asia/Makassar (WITA).
 * Satellite detections are thermal anomalies and must not be interpreted as confirmed fires.
 */
import { HotspotPin, DistrictData } from '../types';
import { KUTIM_DISTRICTS } from '../data/kutimData';

export interface FirmsFetchResult {
  hotspots: HotspotPin[];
  isLiveApi: boolean;
  syncTimestamp: string;
  sourceLabel: string;
  count: number;
  message?: string;
}

export const KUTIM_FIRMS_BBOX = '115.8,-0.1,119.0,1.9'; // Kutai Timur bounding box (west,south,east,north)

export function formatFirmsSyncHeader(customDate: Date = new Date()): string {
  return 'Diperiksa: ' + new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Makassar', dateStyle: 'medium', timeStyle: 'short',
  }).format(customDate) + ' WITA';
}

function pointInPolygon(lat: number, lng: number, polygon: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [yi, xi] = polygon[i];
    const [yj, xj] = polygon[j];
    const intersects = ((yi > lat) !== (yj > lat)) &&
      (lng < ((xj - xi) * (lat - yi)) / ((yj - yi) || Number.EPSILON) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

export function findDistrictForCoordinates(lat: number, lng: number): DistrictData | null {
  return KUTIM_DISTRICTS.find((district) => pointInPolygon(lat, lng, district.polygonCoords)) || null;
}

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"' && line[i + 1] === '"' && quoted) { value += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { values.push(value.trim()); value = ''; }
    else value += char;
  }
  values.push(value.trim());
  return values;
}

function finiteValue(value?: string): number | null {
  if (value === undefined || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatAcquisitionTime(date?: string, time?: string): string {
  const dateDigits = (date || '').replace(/-/g, '');
  if (!dateDigits || !/^\d{8}$/.test(dateDigits) || !time || !/^\d{1,4}$/.test(time)) return 'Waktu akuisisi tidak tersedia';
  const hhmm = time.padStart(4, '0');
  const utc = new Date(Date.UTC(
    Number(dateDigits.slice(0, 4)), Number(dateDigits.slice(4, 6)) - 1, Number(dateDigits.slice(6, 8)),
    Number(hhmm.slice(0, 2)), Number(hhmm.slice(2, 4))
  ));
  if (Number.isNaN(utc.getTime())) return 'Waktu akuisisi tidak tersedia';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Makassar', dateStyle: 'medium', timeStyle: 'short',
  }).format(utc) + ' WITA';
}

export function parseFirmsCsv(csvText: string): HotspotPin[] {
  const lines = csvText.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) throw new Error('Respons NASA FIRMS kosong.');
  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const index = (name: string) => headers.indexOf(name);
  const latIndex = index('latitude');
  const lngIndex = index('longitude');
  if (latIndex < 0 || lngIndex < 0) throw new Error('CSV NASA FIRMS tidak memiliki kolom koordinat.');

  const dateIndex = index('acq_date');
  const timeIndex = index('acq_time');
  const confIndex = index('confidence');
  const satIndex = index('satellite');
  const instrumentIndex = index('instrument');
  const frpIndex = index('frp');
  const brightnessIndex = ['bright_ti4', 'bright_ti5', 'brightness'].map(index).find((i) => i >= 0) ?? -1;

  return lines.slice(1).flatMap((line, rowNumber) => {
    const row = parseCsvLine(line);
    const lat = finiteValue(row[latIndex]);
    const lng = finiteValue(row[lngIndex]);
    if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) return [];

    const district = findDistrictForCoordinates(lat, lng);
    const rawConfidence = confIndex >= 0 ? (row[confIndex] || '').trim() : '';
    const confidenceNumber = finiteValue(rawConfidence);
    const confidenceLabel = rawConfidence
      ? (confidenceNumber === null ? rawConfidence : 'nilai ' + confidenceNumber)
      : 'Tidak tersedia';
    const instrument = instrumentIndex >= 0 ? row[instrumentIndex] : '';
    const satelliteCode = satIndex >= 0 ? row[satIndex] : '';
    const source = instrument || satelliteCode || 'VIIRS';
    const brightness = brightnessIndex >= 0 ? finiteValue(row[brightnessIndex]) : null;
    const frp = frpIndex >= 0 ? finiteValue(row[frpIndex]) : null;
    const acquiredAt = formatAcquisitionTime(
      dateIndex >= 0 ? row[dateIndex] : undefined,
      timeIndex >= 0 ? row[timeIndex] : undefined
    );

    return [{
      id: 'firms-' + (satelliteCode || source) + '-' + (row[dateIndex] || 'date') + '-' +
        (row[timeIndex] || rowNumber) + '-' + lat + '-' + lng,
      districtId: district?.id || 'unknown',
      districtName: district?.name || 'Wilayah belum terpetakan',
      locationName: 'Deteksi anomali termal (' + (district?.name || 'wilayah belum terpetakan') + ')',
      lat, lng,
      svgX: district?.svgX ?? 0,
      svgY: district?.svgY ?? 0,
      confidence: confidenceNumber,
      confidenceLabel,
      satellite: 'NASA FIRMS (' + source + ')',
      detectedAt: acquiredAt,
      brightnessKelvin: brightness,
      frpMw: frp,
      type: 'hotspot' as const,
    }];
  });
}

export async function fetchLiveFirmsHotspots(): Promise<FirmsFetchResult> {
  const syncTimestamp = formatFirmsSyncHeader();
  try {
    const response = await fetch('/api/firms', { cache: 'no-store' });
    if (!response.ok) throw new Error('API NASA gagal: HTTP ' + response.status);
    const csvText = await response.text();
    const hotspots = parseFirmsCsv(csvText);
    const fetchedAt = response.headers.get('x-firms-fetched-at');
    const source = response.headers.get('x-firms-source') || 'VIIRS_NOAA20_NRT,VIIRS_NOAA21_NRT';
    const partialSources = response.headers.get('x-firms-partial-sources') || '';
    return {
      hotspots, isLiveApi: true,
      syncTimestamp: fetchedAt ? formatFirmsSyncHeader(new Date(fetchedAt)) : syncTimestamp,
      sourceLabel: 'NASA FIRMS ' + source,
      count: hotspots.length,
      message: partialSources
        ? 'Feed NASA hanya terhubung sebagian (' + source + '). Feed gagal: ' + partialSources + '. Hasil dapat belum lengkap.'
        : hotspots.length
          ? hotspots.length + ' anomali termal terdeteksi dari NOAA-20/21; perlu verifikasi lapangan.'
          : 'Koneksi NASA NOAA-20/21 berhasil. Tidak ada rekaman deteksi pada cakupan dan rentang waktu yang diminta.',
    };
  } catch (error) {
    console.error('NASA FIRMS:', error);
    return {
      hotspots: [], isLiveApi: false, syncTimestamp: 'Gagal diperiksa: ' + syncTimestamp,
      sourceLabel: 'NASA FIRMS tidak tersedia', count: 0,
      message: 'Data satelit gagal diperbarui. Data sebelumnya tidak boleh dianggap sebagai hasil sinkronisasi terbaru.',
    };
  }
}
