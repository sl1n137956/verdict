const key = 'verdict.odds-preferences.v1';

export function loadOddsPreferences(sports) {
  const allowed = new Set(sports);
  let saved;
  try { saved = JSON.parse(globalThis.localStorage.getItem(key)); } catch { /* Storage can be unavailable. */ }
  return {
    oddsSport: allowed.has(saved?.oddsSport) ? saved.oddsSport : 'all',
    oddsHours: saved?.oddsHours === 48 ? 48 : 24,
  };
}

export function saveOddsPreferences({ oddsSport, oddsHours }) {
  try { globalThis.localStorage.setItem(key, JSON.stringify({ oddsSport, oddsHours })); }
  catch { /* Preferences remain usable for this session. */ }
}
