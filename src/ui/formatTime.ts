/**
 * Formats a time in seconds as a clock reading: m:ss, or h:mm:ss from an hour
 * up. The fraction is dropped (59.9 s reads 0:59), like a media player, so the
 * text changes once a second. Anything that isn't a positive finite number
 * (NaN while a file loads, a negative) reads 0:00.
 */
export function formatTime(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const ss = String(total % 60).padStart(2, '0');
  return h === 0 ? `${m}:${ss}` : `${h}:${String(m).padStart(2, '0')}:${ss}`;
}
