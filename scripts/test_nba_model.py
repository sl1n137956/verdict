import copy
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import nba_model as m  # noqa: E402


def game(i, home, away, hs, as_, day):
    players = [{'id': f'{t}{k}', 'name': f'{t}{k}', 'team': t, 'min': 30.0 if k < 8 else 0.0, 'pts': 12, 'reb': 5, 'ast': 3,
                'stl': 1, 'blk': 0, 'to': 2, 'pm': 2 if t == home else -2, 'fga': 10, 'fta': 3} for t in (home, away) for k in range(9)]
    return {'id': str(i), 'date': f'2020-01-{day:02d}T00:00:00Z', 'type': 2, 'neutral': False, 'home': home, 'away': away,
            'hs': hs, 'as': as_, 'players': players, 'line': None, 'season': 2020}


class NoLeak(unittest.TestCase):
    def test_a_game_result_never_changes_its_own_features(self):
        games = [game(i, 'BOS', 'NY', 100, 90, i + 1) for i in range(5)]
        changed = copy.deepcopy(games)
        changed[-1]['hs'], changed[-1]['as'] = 60, 140
        for p in changed[-1]['players']:
            p['pts'], p['pm'] = 0, -30
        self.assertEqual(m.build_rows(games)[-1]['x'], m.build_rows(changed)[-1]['x'])

    def test_a_missing_regular_counts_as_out(self):
        games = [game(i, 'BOS', 'NY', 100, 90, i + 1) for i in range(5)]
        for p in games[-1]['players']:
            if p['id'] == 'BOS0':
                p['min'] = 0.0
        row = m.build_rows(games)[-1]
        self.assertGreater(row['x']['missing'], 0)
        self.assertGreater(row['x']['out_min'], 0)


if __name__ == '__main__':
    unittest.main()
