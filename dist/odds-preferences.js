const key = 'verdict.odds-preferences.v1';

export function loadOddsPreferences(sports) {
  const allowed = new Set(sports);
  let saved;
  try { saved = JSON.parse(globalThis.localStorage.getItem(key)); } catch { /* Storage can be unavailable. */ }
  const pins = Array.isArray(saved?.pins) ? [...new Set(saved.pins.filter(sport => allowed.has(sport)))] : [];
  return {
    pins, oddsSport: allowed.has(saved?.oddsSport) ? saved.oddsSport : 'all',
    oddsHours: saved?.oddsHours === 48 ? 48 : 24, playsOnly: saved?.playsOnly === true,
  };
}

export function saveOddsPreferences({ pins, oddsSport, oddsHours, playsOnly }) {
  try { globalThis.localStorage.setItem(key, JSON.stringify({ pins, oddsSport, oddsHours, playsOnly })); }
  catch { /* Preferences remain usable for this session. */ }
}

export function orderPinnedSports(sports, pins) {
  const pinned = pins.flatMap(id => sports.find(sport => sport.id === id) ?? []);
  return [...pinned, ...sports.filter(sport => !pins.includes(sport.id))];
}
