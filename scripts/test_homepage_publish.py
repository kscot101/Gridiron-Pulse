#!/usr/bin/env python3
"""Offline Git regression for the one allowed generated-scoreboard conflict."""
import copy
import json
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import resolve_homepage_scoreboard_conflict as resolver


class HomepagePublishTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime.now(timezone.utc)
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.repo = Path(self.folder.name)

    def payload(self, minutes=1):
        return {
            'ok': True, 'fetchedAt': (self.now - timedelta(minutes=minutes)).isoformat(),
            'scoreboard': {'season': {'year': self.now.year, 'type': 2}, 'week': {'number': 13}, 'events': [{
                'id': 'game', 'date': (self.now + timedelta(days=2)).isoformat(),
                'status': {'type': {'state': 'pre', 'completed': False}},
                'competitions': [{'competitors': [
                    {'homeAway': 'away', 'team': {'id': '1', 'abbreviation': 'AAA'}},
                    {'homeAway': 'home', 'team': {'id': '2', 'abbreviation': 'BBB'}},
                ]}],
            }]},
            'previousScoreboard': None,
        }

    def raw(self, payload):
        return (json.dumps(payload, indent=2) + '\n').encode()

    def git(self, *args, check=True):
        return subprocess.run(['git', *args], cwd=self.repo, check=check, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def write(self, name, value):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(value)

    def commit(self, message):
        self.git('add', '.')
        self.git('commit', '-qm', message)

    def conflict(self, main, refresh, other=False):
        self.git('init', '-q', '--initial-branch=main')
        self.git('config', 'user.name', 'Regression Test')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('config', 'commit.gpgsign', 'false')
        self.write(resolver.SCOREBOARD, self.raw(self.payload(20)))
        self.write('README.md', b'base\n')
        for name in ('homepage-snapshot.json', 'homepage-feed-status.json', 'homepage-result-archive.json'):
            self.write('data/' + name, b'{"checkpoint":"base"}\n')
        self.commit('base')
        self.git('checkout', '-qb', 'refresh')
        self.write(resolver.SCOREBOARD, self.raw(refresh))
        if other:
            self.write('README.md', b'refresh edit\n')
        for name in ('homepage-snapshot.json', 'homepage-feed-status.json', 'homepage-result-archive.json'):
            self.write('data/' + name, b'{"checkpoint":"validated refresh"}\n')
        self.commit('refresh checkpoint')
        self.git('checkout', '-q', 'main')
        self.write(resolver.SCOREBOARD, self.raw(main))
        if other:
            self.write('README.md', b'main edit\n')
        self.commit('concurrent score refresh')
        self.git('checkout', '-q', 'refresh')
        self.assertNotEqual(self.git('rebase', 'main', check=False).returncode, 0)

    def assert_checkpoint(self):
        for name in ('homepage-snapshot.json', 'homepage-feed-status.json', 'homepage-result-archive.json'):
            self.assertEqual((self.repo / 'data' / name).read_bytes(), b'{"checkpoint":"validated refresh"}\n')

    def test_newer_main_scoreboard_wins_without_losing_checkpoint(self):
        main, refresh = self.payload(1), self.payload(5)
        self.conflict(main, refresh)
        self.assertEqual(resolver.resolve(self.repo, self.now), 'main')
        self.git('-c', 'core.editor=true', 'rebase', '--continue')
        self.assertEqual((self.repo / resolver.SCOREBOARD).read_bytes(), self.raw(main))
        self.assert_checkpoint()
        self.git('merge-base', '--is-ancestor', 'main', 'HEAD')

    def test_newer_refresh_scoreboard_wins_without_losing_checkpoint(self):
        main, refresh = self.payload(5), self.payload(1)
        self.conflict(main, refresh)
        self.assertEqual(resolver.resolve(self.repo, self.now), 'refresh')
        self.git('-c', 'core.editor=true', 'rebase', '--continue')
        self.assertEqual((self.repo / resolver.SCOREBOARD).read_bytes(), self.raw(refresh))
        self.assert_checkpoint()

    def test_unrelated_conflict_is_not_modified(self):
        self.conflict(self.payload(1), self.payload(5), other=True)
        before = self.git('ls-files', '-u').stdout
        files = {name: (self.repo / name).read_bytes() for name in (resolver.SCOREBOARD, 'README.md')}
        with self.assertRaisesRegex(RuntimeError, 'not exactly'):
            resolver.resolve(self.repo, self.now)
        self.assertEqual(self.git('ls-files', '-u').stdout, before)
        for name, raw in files.items():
            self.assertEqual((self.repo / name).read_bytes(), raw)

    def test_equal_timestamps_preserve_main_bytes(self):
        main = self.payload()
        refresh = {**main, 'note': 'different accompanying metadata'}
        selected, raw, stamp = resolver.choose_payload(self.raw(main), self.raw(refresh), self.now)
        self.assertEqual(selected, 'main')
        self.assertEqual(raw, self.raw(main))
        self.assertEqual(stamp.isoformat(), main['fetchedAt'])

    def test_invalid_payload_cannot_win_with_newer_timestamp(self):
        good = self.payload(5)
        mutations = [
            lambda p: p.update(ok=False),
            lambda p: p.update(fetchedAt=(self.now + timedelta(minutes=6)).isoformat()),
            lambda p: p.update(fetchedAt=(self.now - timedelta(hours=73)).isoformat()),
            lambda p: p.update(fetchedAt='2026-12-04T15:00:00'),
            lambda p: p['scoreboard'].update(events=[]),
            lambda p: p['scoreboard']['events'].append(copy.deepcopy(p['scoreboard']['events'][0])),
            lambda p: p['scoreboard']['events'][0]['competitions'][0].update(competitors=[]),
            lambda p: p['scoreboard']['events'][0]['status']['type'].update(state='in'),
        ]
        for mutate in mutations:
            bad = self.payload(1)
            mutate(bad)
            with self.subTest(payload=bad):
                self.assertEqual(resolver.choose_payload(self.raw(good), self.raw(bad), self.now)[0], 'main')
                self.assertEqual(resolver.choose_payload(self.raw(bad), self.raw(good), self.now)[0], 'refresh')
        with self.assertRaisesRegex(RuntimeError, 'Neither'):
            resolver.choose_payload(b'not JSON', b'{}', self.now)


if __name__ == '__main__':
    unittest.main(verbosity=2)
