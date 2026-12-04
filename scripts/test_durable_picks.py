#!/usr/bin/env python3
"""Regression tests: source transport and canonical ledger stay trustworthy."""
import json
import tempfile
import unittest
from copy import deepcopy
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch
from projection_trial import load_capture_source, utc, verify_ledger, fresh, capture_source_fresh, freeze_from_source, digest

class DurableTests(unittest.TestCase):
    def test_original_ledger_fingerprints(self):
        verify_ledger(json.loads(Path('data/projection-trial-ledger.json').read_text())['forecasts'])
    def test_local_current_source_avoids_kv_dependency(self):
        now=utc()
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder);s={'generatedAt':now.isoformat(),'games':[]}
            (p/'homepage-snapshot.json').write_text(json.dumps({'ok':True,'snapshot':s}))
            with patch('projection_trial.get',side_effect=AssertionError('Unnecessary KV dependency')):
                self.assertEqual(load_capture_source(p,now),s)
    def test_stale_source_timestamp_not_rewritten(self):
        now=utc();stamp=(now-timedelta(hours=8)).isoformat()
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder);s={'generatedAt':stamp,'games':[]}
            (p/'homepage-snapshot.json').write_text(json.dumps({'ok':True,'snapshot':s}))
            with patch('projection_trial.get',side_effect=ValueError('unavailable')):
                result=load_capture_source(p,now)
            self.assertEqual(result['generatedAt'],stamp)
            self.assertFalse(fresh(result['generatedAt'],now,2))
    def test_newest_source_selected(self):
        now=utc()
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder);s={'generatedAt':(now-timedelta(hours=4)).isoformat()}
            (p/'homepage-snapshot.json').write_text(json.dumps({'ok':True,'snapshot':s}))
            with patch('projection_trial.get') as get:
                get.return_value.json.return_value={'ok':True,'snapshot':{'generatedAt':now.isoformat()}}
                self.assertEqual(load_capture_source(p,now)['generatedAt'],now.isoformat())
    def test_new_wrapper_does_not_hide_invalid_underlying_source(self):
        now=utc()
        for stamp in [(now-timedelta(hours=4)).isoformat(),(now+timedelta(seconds=301)).isoformat(),'invalid','']:
            with self.subTest(source=stamp), tempfile.TemporaryDirectory() as folder:
                p=Path(folder)
                invalid={'generatedAt':now.isoformat(),'sourceGeneratedAt':stamp}
                valid={'generatedAt':(now-timedelta(minutes=1)).isoformat(),'sourceGeneratedAt':(now-timedelta(minutes=20)).isoformat()}
                (p/'homepage-snapshot.json').write_text(json.dumps({'ok':True,'snapshot':invalid}))
                with patch('projection_trial.get') as get:
                    get.return_value.json.return_value={'ok':True,'snapshot':valid}
                    self.assertEqual(load_capture_source(p,now),valid)
                    get.assert_called_once()
    def test_invalid_underlying_source_does_not_create_capture(self):
        now=utc()
        record={'id':'g|1|trial','kickoff':(now+timedelta(days=1)).isoformat(),'predictions':{'passing_yards':215}}
        for stamp in [(now-timedelta(hours=4)).isoformat(),(now+timedelta(seconds=301)).isoformat(),'invalid','']:
            with self.subTest(source=stamp):
                source={'generatedAt':now.isoformat(),'sourceGeneratedAt':stamp}
                ledger={}
                self.assertFalse(capture_source_fresh(source,now,2))
                self.assertFalse(freeze_from_source(ledger,record,source,now,hours=2))
                self.assertEqual(ledger,{})
    def test_capture_preserves_actual_source_and_existing_fingerprint(self):
        now=utc()
        source={'generatedAt':now.isoformat(),'sourceGeneratedAt':(now-timedelta(minutes=40)).isoformat()}
        record={'id':'g|1|trial','kickoff':(now+timedelta(days=1)).isoformat(),'predictions':{'passing_yards':215}}
        ledger={}
        self.assertTrue(freeze_from_source(ledger,record,source,now,hours=2))
        captured=ledger[record['id']]
        self.assertEqual(captured['sourceGeneratedAt'],source['sourceGeneratedAt'])
        self.assertEqual(captured['sourceHash'],digest(source))
        self.assertEqual(captured['predictions'],record['predictions'])
        original=deepcopy(ledger)
        newer={**source,'sourceGeneratedAt':now.isoformat()}
        self.assertFalse(freeze_from_source(ledger,{**record,'predictions':{'passing_yards':999}},newer,now,hours=2))
        self.assertEqual(ledger,original)
        verify_ledger(ledger)
    def test_source_without_underlying_timestamp_keeps_original_generation(self):
        now=utc()
        source={'generatedAt':(now-timedelta(minutes=20)).isoformat()}
        record={'id':'g|1|trial','kickoff':(now+timedelta(days=1)).isoformat(),'predictions':{'passing_yards':215}}
        ledger={}
        self.assertTrue(freeze_from_source(ledger,record,source,now,hours=2))
        self.assertEqual(ledger[record['id']]['sourceGeneratedAt'],source['generatedAt'])
    def test_source_aging_during_model_work_is_rechecked_at_capture(self):
        started=utc()
        source={'generatedAt':started.isoformat(),'sourceGeneratedAt':(started-timedelta(hours=1,minutes=50)).isoformat()}
        self.assertTrue(capture_source_fresh(source,started,2))
        record={'id':'g|1|trial','kickoff':(started+timedelta(days=1)).isoformat(),'predictions':{'passing_yards':215}}
        ledger={}
        self.assertFalse(freeze_from_source(ledger,record,source,started+timedelta(minutes=15),hours=2))
        self.assertEqual(ledger,{})

if __name__=='__main__':unittest.main(verbosity=2)
