#!/usr/bin/env python3
"""Resolve only the generated scoreboard conflict during a refresh rebase.

The two complete payloads remain intact. The newer valid source wins, with
the already-rebased main version preferred on equal fetch timestamps.
"""
import json
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from refresh_homepage_feed import parsed_time, team_identity

SCOREBOARD = 'data/homepage-scoreboard.json'
MAX_AGE = timedelta(hours=72)
FUTURE_ALLOWANCE = timedelta(minutes=5)


def valid_timestamp(raw, now):
    try:
        payload = json.loads(raw)
        if not isinstance(payload, dict) or payload.get('ok') is not True:
            return None
        checked = parsed_time(payload.get('fetchedAt'))
        if not checked or checked > now + FUTURE_ALLOWANCE or now - checked > MAX_AGE:
            return None
        board = payload.get('scoreboard') or {}
        season, week = board.get('season') or {}, (board.get('week') or {}).get('number')
        year, kind = season.get('year'), season.get('type')
        if type(year) is not int or not 1900 <= year <= 9999 or type(kind) is not int or kind not in (1, 2, 3):
            return None
        if type(week) is not int or week < 1 or not isinstance(board.get('events'), list) or not board['events']:
            return None
        ids = set()
        for event in board['events']:
            event_id = event.get('id')
            kickoff = parsed_time(event.get('date'))
            competition = (event.get('competitions') or [{}])[0]
            status = (event.get('status') or competition.get('status') or {}).get('type') or {}
            state, completed = status.get('state'), status.get('completed')
            if not event_id or str(event_id) in ids or not kickoff or state not in ('pre', 'in', 'post'):
                return None
            ids.add(str(event_id))
            if (state == 'post') != (completed is True) or (completed and state != 'post'):
                return None
            if state != 'pre' and kickoff > checked + FUTURE_ALLOWANCE:
                return None
            if state == 'pre' and kickoff < checked - timedelta(hours=6):
                return None
            sides = competition.get('competitors') or []
            if len(sides) != 2 or {side.get('homeAway') for side in sides} != {'away', 'home'}:
                return None
            teams = [side.get('team') or {} for side in sides]
            if any(not team.get('abbreviation') or not team_identity(team) for team in teams):
                return None
            if team_identity(teams[0]) == team_identity(teams[1]):
                return None
        return checked
    except (AttributeError, IndexError, KeyError, TypeError, ValueError):
        return None


def choose_payload(main_raw, refresh_raw, now):
    main_time = valid_timestamp(main_raw, now)
    refresh_time = valid_timestamp(refresh_raw, now)
    if main_time is not None and (refresh_time is None or main_time >= refresh_time):
        return 'main', main_raw, main_time
    if refresh_time is not None:
        return 'refresh', refresh_raw, refresh_time
    raise RuntimeError('Neither conflicted scoreboard has a valid source timestamp and slate; publication stopped')


def git(repo, *args):
    return subprocess.run(['git', *args], cwd=repo, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout


def resolve(repo=Path('.'), now=None):
    repo = repo.resolve()
    now = now or datetime.now(timezone.utc)
    active = False
    for name in ('rebase-merge', 'rebase-apply'):
        location = Path(git(repo, 'rev-parse', '--git-path', name).decode().strip())
        active = active or (location if location.is_absolute() else repo / location).is_dir()
    if not active:
        raise RuntimeError('No active rebase; no files were changed')
    conflicts = set(filter(None, git(repo, 'diff', '--name-only', '--diff-filter=U', '-z').decode().split('\0')))
    if conflicts != {SCOREBOARD}:
        raise RuntimeError('Conflict set is not exactly the generated scoreboard; no files were changed')
    # In a rebase, stage 2 is main plus already-replayed commits and stage 3
    # is this refresh commit. A missing side is a deletion, which we do not resolve.
    main_raw = git(repo, 'show', ':2:' + SCOREBOARD)
    refresh_raw = git(repo, 'show', ':3:' + SCOREBOARD)
    selected, raw, checked = choose_payload(main_raw, refresh_raw, now)
    destination = repo / SCOREBOARD
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as temporary:
        temporary.write(raw)
        temporary_path = Path(temporary.name)
    temporary_path.replace(destination)
    git(repo, 'add', '--', SCOREBOARD)
    print('Resolved generated scoreboard using ' + selected + ' payload fetched ' + checked.isoformat(), flush=True)
    return selected


if __name__ == '__main__':
    try:
        resolve()
    except (RuntimeError, subprocess.CalledProcessError) as error:
        print('Scoreboard conflict resolution stopped: ' + str(error), file=sys.stderr)
        sys.exit(1)
