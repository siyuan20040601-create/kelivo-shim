// Coordinates are used transiently, rounded before the third-party weather call.
const weatherText = code => !Number.isInteger(code) || code < 0 ? null : code === 0 ? '晴' : code <= 2 ? '晴间多云' : code === 3 ? '阴天'
  : [45,48].includes(code) ? '有雾' : [51,53,55,56,57].includes(code) ? '有毛毛雨'
  : [61,80].includes(code) ? '有小雨' : [63,81].includes(code) ? '有中雨'
  : [65,82].includes(code) ? '有大雨' : [66,67].includes(code) ? '有冻雨'
  : [71,73,75,77,85,86].includes(code) ? '有雪' : [95,96,99].includes(code) ? '有雷雨' : null;
export function coarseLocation(raw) {
  if (!raw || typeof raw.latitude !== 'number' || typeof raw.longitude !== 'number'
    || !Number.isFinite(raw.latitude) || !Number.isFinite(raw.longitude)
    || Math.abs(raw.latitude) > 90 || Math.abs(raw.longitude) > 180) return null;
  return { latitude: Math.round(raw.latitude * 10) / 10, longitude: Math.round(raw.longitude * 10) / 10 };
}
export async function fetchWhereWeather(raw, { fetchImpl = fetch } = {}) {
  const position = coarseLocation(raw); if (!position) return null;
  try {
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.search = new URLSearchParams({ ...position, current: 'temperature_2m,apparent_temperature,weather_code', timezone: 'UTC' });
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(6000) });
    if (!response.ok) return null;
    const current = (await response.json()).current;
    const description = weatherText(current?.weather_code);
    const weatherAt = typeof current?.time === 'string' ? current.time.replace(/Z$/, '') + 'Z' : '';
    if (!Number.isFinite(current?.temperature_2m) || !description || !Number.isFinite(Date.parse(weatherAt))) return null;
    return { temperature_c: current.temperature_2m, apparent_temperature_c: current.apparent_temperature,
      code: current.weather_code, description, weather_at: weatherAt };
  } catch { return null; }
}
