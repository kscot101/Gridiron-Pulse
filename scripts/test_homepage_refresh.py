#!/usr/bin/env python3
"""Regression coverage for validated homepage refreshes and failed warm-ups."""
import contextlib
import copy
import io
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import refresh_homepage_feed as feed


class HomepageRefreshTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime.now(timezone.utc)
        self.season = {'year': self.now.year, 'type': 2}
        self.week = 13
        self.kickoff = (self.now + timedelta(days=2)).isoformat()
        self.board = {
            'season': self.season, 'week': {'number': self.week},
            'events': [{
                'id': 'current', 'date': self.kickoff,
                'status': {'type': {'state': 'pre', 'completed': False}},
                'competitions': [{'competitors': [
                    {'homeAway': 'away', 'team': {'id': '1', 'abbreviation': 'A'}},
                    {'homeAway': 'home', 'team': {'id': '2', 'abbreviation': 'B'}},
                ]}],
            }],
        }
        self.health = {'ok': True, 'bindings': {'kv': True}, 'routes': ['/run-now']}

    def snapshot(self, age_minutes=1, sample_count=1):
        return {
            'generatedAt': (self.now - timedelta(minutes=age_minutes)).isoformat(),
            'sourceGeneratedAt': (self.now - timedelta(minutes=age_minutes + 1)).isoformat(),
            'season': {**self.season, 'week': self.week},
            'games': [{
                'id': 'current', 'date': self.kickoff,
                'teams': {'away': {'id': '1', 'abbreviation': 'A'}, 'home': {'id': '2', 'abbreviation': 'B'}},
                'status': {'state': 'pre', 'completed': False},
            }],
            'playerEdge': [{'gameId': 'current', 'evidence': {'formSamples': {'away': sample_count, 'home': sample_count}}, 'picks': []}],
            'results': [],
        }

    def valid(self, snapshot, board=None):
        return feed.check(snapshot, self.season, self.week, {'current'}, board or self.board)

    def run_refresh(self, responses, existing=None):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            if existing:
                (path / 'homepage-snapshot.json').write_text(json.dumps(existing))
            with patch.object(feed, 'DATA', path), \
                    patch.object(feed, 'MAX_REFRESH_PASSES', 3), \
                    patch.object(feed, 'request_json', side_effect=responses), \
                    patch.object(feed.time, 'sleep'), \
                    contextlib.redirect_stdout(io.StringIO()):
                status = feed.main()
            report = json.loads((path / 'homepage-feed-status.json').read_text())
            mirror_path = path / 'homepage-snapshot.json'
            mirror = json.loads(mirror_path.read_text()) if mirror_path.exists() else None
            return status, report, mirror

    def test_later_503_preserves_successful_pass_and_original_timestamps(self):
        good = self.snapshot()
        status, report, mirror = self.run_refresh([
            self.board, self.health, {'snapshot': self.snapshot(age_minutes=180)},
            {'ok': True, 'snapshot': good}, RuntimeError('Homepage source returned HTTP 503'),
        ])
        self.assertEqual(status, 0)
        self.assertTrue(report['ok'])
        self.assertTrue(report['partialRefresh'])
        self.assertTrue(report['retainedValidatedSnapshot'])
        self.assertFalse(report['historyWarmupComplete'])
        self.assertIn('503', report['refreshWarning'])
        self.assertEqual(mirror['snapshot']['generatedAt'], good['generatedAt'])
        self.assertEqual(mirror['snapshot']['sourceGeneratedAt'], good['sourceGeneratedAt'])

    def test_fresh_latest_is_preserved_before_optional_warmup_fails(self):
        good = self.snapshot()
        status, report, mirror = self.run_refresh([
            self.board, self.health, {'snapshot': good}, RuntimeError('Temporary warm-up failure'),
        ])
        self.assertEqual(status, 0)
        self.assertFalse(report['refreshed'])
        self.assertTrue(report['retainedValidatedSnapshot'])
        self.assertEqual(mirror['snapshot']['generatedAt'], good['generatedAt'])

    def test_time_budget_keeps_checkpoint_without_starting_next_pass(self):
        good = self.snapshot()
        responses = [
            self.board, self.health, {'snapshot': self.snapshot(age_minutes=180)},
            {'ok': True, 'snapshot': good},
        ]
        calls = []

        def source(url, method='GET', token=''):
            calls.append((url, method))
            return responses[len(calls) - 1]

        # One pass completes, then only 100 seconds remain. The next pass
        # needs both the 65-second KV settle wait and its 100-second request.
        with patch.object(feed.time, 'monotonic', side_effect=[1000, 1100, 1500]):
            status, report, mirror = self.run_refresh(source)
        self.assertEqual(status, 0)
        self.assertTrue(report['partialRefresh'])
        self.assertTrue(report['retainedValidatedSnapshot'])
        self.assertFalse(report['historyWarmupComplete'])
        self.assertIn('time budget', report['refreshWarning'])
        self.assertEqual(len(report['refreshPasses']), 1)
        self.assertEqual(len(calls), 4)
        self.assertEqual(sum(method == 'POST' for _, method in calls), 1)
        self.assertEqual(mirror['snapshot']['generatedAt'], good['generatedAt'])
        self.assertEqual(mirror['snapshot']['sourceGeneratedAt'], good['sourceGeneratedAt'])

    def test_invalid_later_response_does_not_replace_validated_mirror(self):
        good, wrong = self.snapshot(), self.snapshot(age_minutes=0)
        wrong['games'][0]['teams']['away']['id'] = '3'
        status, report, mirror = self.run_refresh([
            self.board, self.health, {'snapshot': self.snapshot(age_minutes=180)},
            {'ok': True, 'snapshot': good}, {'ok': True, 'snapshot': wrong},
        ])
        self.assertEqual(status, 0)
        self.assertTrue(report['partialRefresh'])
        self.assertEqual(mirror['snapshot']['games'][0]['teams']['away']['id'], '1')
        self.assertEqual(mirror['snapshot']['generatedAt'], good['generatedAt'])

    def test_failure_without_valid_pass_never_refreshes_old_timestamp(self):
        old = {'ok': True, 'snapshot': self.snapshot(age_minutes=240)}
        status, report, mirror = self.run_refresh([
            self.board, self.health, {'snapshot': self.snapshot(age_minutes=180)},
            RuntimeError('Homepage source returned HTTP 503'),
        ], existing=old)
        self.assertEqual(status, 1)
        self.assertFalse(report['ok'])
        self.assertNotIn('retainedValidatedSnapshot', report)
        self.assertEqual(mirror, old)

    def test_complete_current_source_needs_no_regeneration(self):
        good = self.snapshot(sample_count=3)
        status, report, mirror = self.run_refresh([self.board, self.health, {'snapshot': good}])
        self.assertEqual(status, 0)
        self.assertTrue(report['historyWarmupComplete'])
        self.assertNotIn('analysisWarning', report)
        self.assertNotIn('partialRefresh', report)
        self.assertEqual(mirror['snapshot']['generatedAt'], good['generatedAt'])

    def test_wrong_opponent_or_kickoff_rejected_despite_fresh_timestamp(self):
        original = self.snapshot()
        self.assertTrue(self.valid(original))
        wrong_team = copy.deepcopy(original)
        wrong_team['games'][0]['teams']['home']['id'] = '3'
        self.assertFalse(self.valid(wrong_team))
        wrong_time = copy.deepcopy(original)
        wrong_time['games'][0]['date'] = (self.now + timedelta(days=3)).isoformat()
        self.assertFalse(self.valid(wrong_time))

    def test_expired_week_missing_duplicate_and_extra_games_rejected(self):
        original = self.snapshot()
        for mutate in [
            lambda s: s['season'].update(week=self.week - 1),
            lambda s: s.update(games=[]),
            lambda s: s['games'].append(copy.deepcopy(s['games'][0])),
            lambda s: s['games'].append({**copy.deepcopy(s['games'][0]), 'id': 'old-game'}),
        ]:
            value = copy.deepcopy(original)
            mutate(value)
            self.assertFalse(self.valid(value))
        self.assertFalse(self.valid(self.snapshot(age_minutes=180)))
        self.assertFalse(self.valid(self.snapshot(age_minutes=-10)))

    def test_pregame_state_cannot_override_known_final(self):
        board = copy.deepcopy(self.board)
        board['events'][0]['status']['type'] = {'state': 'post', 'completed': True}
        self.assertFalse(self.valid(self.snapshot(), board))

    def test_new_wrapper_timestamp_does_not_make_old_source_current(self):
        value = self.snapshot()
        value['sourceGeneratedAt'] = (self.now - timedelta(hours=4)).isoformat()
        self.assertFalse(self.valid(value))

    def test_missing_source_timestamp_is_explicit_and_not_fabricated(self):
        good = self.snapshot(sample_count=3)
        del good['sourceGeneratedAt']
        status, report, mirror = self.run_refresh([self.board, self.health, {'snapshot': good}])
        self.assertEqual(status, 0)
        self.assertEqual(report['sourceTimestampStatus'], 'missing')
        self.assertIsNone(report['sourceGeneratedAt'])
        self.assertNotIn('sourceGeneratedAt', mirror['snapshot'])
        self.assertEqual(mirror['snapshot']['generatedAt'], good['generatedAt'])
        self.assertIsNotNone(feed.parsed_time(report['validatedAt']))

    def test_recovery_checks_both_mirror_and_scores_without_network(self):
        fresh = self.snapshot(sample_count=3)
        current = self.now.isoformat()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            def write(snapshot=fresh, checked=current, scored=current, ok=True):
                (root / 'homepage-feed-status.json').write_text(json.dumps({
                    'ok': ok, 'checkedAt': checked, 'generatedAt': snapshot['generatedAt'],
                }))
                (root / 'homepage-snapshot.json').write_text(json.dumps({'ok': True, 'snapshot': snapshot}))
                (root / 'homepage-scoreboard.json').write_text(json.dumps({'ok': True, 'fetchedAt': scored, 'scoreboard': self.board}))
            old = (self.now - timedelta(minutes=46)).isoformat()
            future = (self.now + timedelta(minutes=6)).isoformat()
            with patch.object(feed, 'request_json', side_effect=AssertionError('network not allowed')):
                self.assertTrue(feed.recovery_needed(root))
                write()
                self.assertFalse(feed.recovery_needed(root))
                write(scored=old)
                self.assertTrue(feed.recovery_needed(root))
                write(checked=old)
                self.assertTrue(feed.recovery_needed(root))
                write(checked=future)
                self.assertTrue(feed.recovery_needed(root))
                write(ok=False)
                self.assertTrue(feed.recovery_needed(root))
                write(snapshot=self.snapshot(age_minutes=46))
                self.assertTrue(feed.recovery_needed(root))
                older_input = copy.deepcopy(fresh)
                older_input['sourceGeneratedAt'] = old
                write(snapshot=older_input)
                self.assertTrue(feed.recovery_needed(root))
                wrong = copy.deepcopy(fresh)
                wrong['games'][0]['teams']['home']['id'] = 'wrong'
                write(snapshot=wrong)
                self.assertTrue(feed.recovery_needed(root))
                no_input_time = copy.deepcopy(fresh)
                del no_input_time['sourceGeneratedAt']
                write(snapshot=no_input_time)
                self.assertFalse(feed.recovery_needed(root))
                (root / 'homepage-feed-status.json').write_text('invalid')
                self.assertTrue(feed.recovery_needed(root))

    def test_future_game_cannot_be_marked_live(self):
        value = self.snapshot()
        value['games'][0]['status'] = {'state': 'in', 'completed': False}
        self.assertFalse(self.valid(value))


if __name__ == '__main__':
    unittest.main(verbosity=2)
