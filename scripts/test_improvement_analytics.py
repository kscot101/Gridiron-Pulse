#!/usr/bin/env python3
"""Behavioral tests for leakage, missing data, sample sizes and read-only output."""
import copy
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import improvement_analytics as lab


NOW = datetime(2026, 12, 10, 12, tzinfo=timezone.utc)
COMMIT = "a" * 40


def fixture(count=1, position="QB"):
    ledger = {"version": 1, "forecasts": {}, "outcomes": {}}
    defense = {"schemaVersion": 1, "ok": True, "generatedAt": lab.iso(NOW - timedelta(hours=1)),
               "through": "2026-12-07", "teams": {t: {"schedule": [], "games": []} for t in ("SF", "BUF")}}
    player = {"id": "00-0000001", "position": "RB", "games": []}
    players = {"schemaVersion": 1, "ok": True, "generatedAt": defense["generatedAt"], "players": {player["id"]: player}}
    for index in range(count):
        gid, athlete = str(401000001 + index), str(1001 + index)
        kickoff = NOW - timedelta(days=count - index + 2)
        league_id = f"2026_{index + 1:02d}_SF_BUF"
        for team, opponent in (("SF", "BUF"), ("BUF", "SF")):
            defense["teams"][team]["schedule"].append({"id": league_id, "espnId": gid, "date": lab.iso(kickoff), "opponent": opponent, "completed": True})
            defense["teams"][team]["games"].append({"id": league_id, "espnId": gid, "opponent": opponent,
                "values": {p + "_" + field: 10 if index < 3 else 20 for p, field in lab.PLAYER_METRICS.items()}})
        player["games"].append({"id": league_id, "team": "SF", "opponent": "BUF", "values": {"scrimmageYards": 40, "carries": 10}})
        for offset, model in enumerate(lab.MODELS):
            key = "|".join((gid, athlete, model))
            prediction = 10.0 if offset == 0 else 20.0
            record = {"id": key, "gameId": gid, "athleteId": athlete, "player_id": f"00-{index + 1:07d}",
                      "position": position, "team": "SF", "opponent": "BUF", "model": model,
                      "kickoff": lab.iso(kickoff), "recordedAt": lab.iso(kickoff - timedelta(hours=1) + timedelta(seconds=offset * 30)),
                      "sourceGeneratedAt": lab.iso(kickoff - timedelta(hours=2)), "sourceHash": "a" * 64,
                      "conditionalOnPlaying": True, "predictions": {lab.PRIMARY[position]: prediction}}
            record["forecastHash"] = lab.frozen_hash(record)
            ledger["forecasts"][key] = record
            ledger["outcomes"][key] = {"status": "FINAL", "evaluatedAt": lab.iso(NOW - timedelta(hours=3)), "actualSourceHash": "b" * 64,
                "metrics": {lab.PRIMARY[position]: {"prediction": prediction, "actual": 0.0, "status": "GRADED", "error": 9999, "absoluteError": 9999}}}
    return ledger, defense, players


def report(inputs):
    return lab.build_report(*inputs, now=NOW, source_commit=COMMIT)


def rehash(record):
    record["forecastHash"] = lab.frozen_hash(record)


class SavedEvaluationTests(unittest.TestCase):
    def test_zero_is_an_actual_and_errors_are_recomputed(self):
        result = report(fixture())
        self.assertEqual(result["status"], "available")
        self.assertEqual(result["evaluation"]["eligibleForecasts"], 2)
        pair = result["evaluation"]["pairedComparisons"][0]
        self.assertEqual((pair["n"], pair["trialMAE"], pair["baselineMAE"]), (1, 20, 10))
        self.assertEqual(pair["sampleStatus"], "small_sample")
        self.assertEqual(result["evaluation"]["metrics"][0]["biasActualMinusPredicted"], -10)

    def test_missing_null_boolean_and_numeric_string_actuals_are_not_zero(self):
        for missing in (None, True, "0"):
            with self.subTest(value=missing):
                inputs = fixture()
                for outcome in inputs[0]["outcomes"].values():
                    outcome["metrics"]["passing_yards"]["actual"] = missing
                result = report(inputs)
                self.assertEqual(result["status"], "not_ready")
                self.assertEqual(result["evaluation"]["excluded"], {"missing_primary_actual": 2})
                self.assertEqual(result["evaluation"]["metrics"], [])

    def test_absent_outcomes_and_nonfinal_games_are_withheld(self):
        inputs = fixture()
        inputs[0]["outcomes"] = {}
        self.assertEqual(report(inputs)["evaluation"]["excluded"], {"not_final": 2})
        inputs = fixture()
        for team in inputs[1]["teams"].values():
            team["schedule"][0]["completed"] = False
        self.assertEqual(report(inputs)["evaluation"]["excluded"], {"not_final": 2})

    def test_capture_at_after_and_within_five_minutes_of_kickoff_is_rejected(self):
        for before in (-1, 0, 60, 300):
            with self.subTest(seconds_before=before):
                inputs = fixture()
                for record in inputs[0]["forecasts"].values():
                    record["recordedAt"] = lab.iso(lab.stamp(record["kickoff"]) - timedelta(seconds=before))
                    rehash(record)
                self.assertEqual(report(inputs)["evaluation"]["excluded"], {"late_or_invalid_capture": 2})

    def test_source_after_capture_or_too_old_is_rejected(self):
        for delta in (1, -3 * 3600 - 1):
            with self.subTest(source_offset=delta):
                inputs = fixture()
                for record in inputs[0]["forecasts"].values():
                    record["sourceGeneratedAt"] = lab.iso(lab.stamp(record["recordedAt"]) + timedelta(seconds=delta))
                    rehash(record)
                self.assertEqual(report(inputs)["evaluation"]["excluded"], {"late_or_invalid_capture": 2})

    def test_naive_timestamps_and_mismatched_kickoff_are_rejected(self):
        for field, value in (("recordedAt", "2026-12-07T10:00:00"), ("kickoff", "2026-12-08T12:00:00Z")):
            inputs = fixture()
            for record in inputs[0]["forecasts"].values():
                record[field] = value
                rehash(record)
            self.assertEqual(report(inputs)["evaluation"]["excluded"], {"unverified_capture_timing": 2})

    def test_future_results_and_results_before_game_are_rejected(self):
        for at in (NOW + timedelta(seconds=1), NOW - timedelta(days=30)):
            inputs = fixture()
            for outcome in inputs[0]["outcomes"].values():
                outcome["evaluatedAt"] = lab.iso(at)
            self.assertEqual(report(inputs)["evaluation"]["excluded"], {"invalid_outcome_provenance": 2})

    def test_hash_integrity_and_outcome_prediction_mismatch(self):
        inputs = fixture()
        for record in inputs[0]["forecasts"].values():
            record["predictions"]["passing_yards"] += 1
        self.assertEqual(report(inputs)["evaluation"]["excluded"], {"frozen_hash_mismatch": 2})
        for record in inputs[0]["forecasts"].values():
            rehash(record)
        self.assertEqual(report(inputs)["evaluation"]["excluded"], {"outcome_forecast_mismatch": 2})

    def test_duplicate_identity_excludes_all_copies_and_never_inflates_n(self):
        inputs = fixture()
        first = next(iter(inputs[0]["forecasts"].values()))
        inputs[0]["forecasts"]["duplicate"] = copy.deepcopy(first)
        result = report(inputs)["evaluation"]
        self.assertEqual(result["excluded"]["duplicate_player_game_model"], 2)
        self.assertEqual(result["eligibleForecasts"], 1)
        self.assertEqual(result["pairedComparisons"], [])
        self.assertEqual(result["inputForecasts"], result["eligibleForecasts"] + sum(result["excluded"].values()))

    def test_different_capture_windows_are_not_paired(self):
        inputs = fixture()
        baseline = next(iter(inputs[0]["forecasts"].values()))
        baseline["recordedAt"] = lab.iso(lab.stamp(baseline["recordedAt"]) - timedelta(minutes=6))
        rehash(baseline)
        result = report(inputs)
        self.assertEqual(result["evaluation"]["eligibleForecasts"], 2)
        self.assertEqual(result["evaluation"]["pairExclusions"], {"captures_more_than_five_minutes_apart": 1})
        self.assertEqual(result["status"], "not_ready")

    def test_conflicting_actuals_are_not_paired(self):
        inputs = fixture()
        next(iter(inputs[0]["outcomes"].values()))["metrics"]["passing_yards"]["actual"] = 1
        result = report(inputs)["evaluation"]
        self.assertEqual(result["pairedComparisons"], [])
        self.assertEqual(result["pairExclusions"], {"conflicting_actuals": 1})

    def test_same_game_many_players_does_not_satisfy_independent_game_gate(self):
        inputs = fixture()
        originals = list(inputs[0]["forecasts"].values())
        for athlete in range(2000, 2040):
            for original in originals:
                clone = copy.deepcopy(original)
                clone["athleteId"] = str(athlete)
                clone["player_id"] = f"00-{athlete:07d}"
                clone["id"] = "|".join((clone["gameId"], clone["athleteId"], clone["model"]))
                rehash(clone)
                inputs[0]["forecasts"][clone["id"]] = clone
                inputs[0]["outcomes"][clone["id"]] = copy.deepcopy(inputs[0]["outcomes"][original["id"]])
        pair = report(inputs)["evaluation"]["pairedComparisons"][0]
        self.assertEqual((pair["n"], pair["uniquePlayers"], pair["uniqueGames"]), (41, 41, 1))
        self.assertEqual(pair["sampleStatus"], "small_sample")

    def test_unavailable_data_has_explicit_requirements_and_no_fake_accuracy(self):
        result = report((None, None, None))
        self.assertEqual(result["status"], "not_ready")
        self.assertTrue(result["missingInputs"])
        self.assertEqual(result["evaluation"]["metrics"], [])
        self.assertTrue(all(o["status"] == "not_ready" for o in result["opportunities"]))
        self.assertIn("Not ready", lab.markdown(result))

    def test_malformed_shapes_are_excluded_without_crashing(self):
        inputs = fixture()
        for record in inputs[0]["forecasts"].values():
            record["position"] = []
        self.assertEqual(report(inputs)["evaluation"]["excluded"], {"unsupported_model_or_position": 2})
        inputs = fixture()
        inputs[1]["teams"]["SF"]["schedule"][0]["opponent"] = []
        self.assertEqual(report(inputs)["status"], "not_ready")
        self.assertIsNone(lab.number(10 ** 1000))
        self.assertIsNone(lab.number(float("inf")))


class CoverageTests(unittest.TestCase):
    def test_descriptive_coverage_and_saved_metrics_stay_separate(self):
        inputs = fixture(6)
        before = report(inputs)
        self.assertEqual(before["coverage"]["defenseTrendWindows"], 8)
        self.assertEqual(before["coverage"]["playerCoverage"]["RB"]["fiveGameUsageWindows"], 1)
        window = before["coverage"]["largestDescriptiveChanges"][0]
        self.assertEqual((window["previous3Mean"], window["latest3Mean"], window["change"]), (10, 20, 10))
        for team in inputs[1]["teams"].values():
            for game in team["games"]:
                for key in game["values"]:
                    game["values"][key] *= 10
        self.assertEqual(before["evaluation"], report(inputs)["evaluation"])

    def test_latest_missing_defense_game_cannot_be_replaced_by_an_older_game(self):
        inputs = fixture(7)
        inputs[1]["teams"]["SF"]["games"].pop()
        result = report(inputs)["coverage"]
        self.assertEqual(result["defenseTrendWindows"], 4)
        self.assertEqual(result["defenseTeamsWithWindows"], 1)

    def test_missing_usage_and_duplicate_appearance_do_not_create_five_game_windows(self):
        inputs = fixture(6)
        player = next(iter(inputs[2]["players"].values()))
        player["games"][-1]["values"]["carries"] = None
        coverage = report(inputs)["coverage"]["playerCoverage"]["RB"]
        self.assertEqual(coverage["fiveGameUsageWindows"], 0)
        self.assertEqual(coverage["fiveGameYardageWindows"], 1)
        player["games"].append(copy.deepcopy(player["games"][-1]))
        self.assertEqual(report(inputs)["coverage"]["playerCoverage"]["RB"]["fiveGameYardageWindows"], 0)

    def test_negative_usage_is_invalid_while_negative_yardage_is_valid(self):
        inputs = fixture(6)
        player = next(iter(inputs[2]["players"].values()))
        player["games"][-1]["values"].update({"scrimmageYards": -4, "carries": -1})
        coverage = report(inputs)["coverage"]["playerCoverage"]["RB"]
        self.assertEqual(coverage["fiveGameYardageWindows"], 1)
        self.assertEqual(coverage["fiveGameUsageWindows"], 0)

    def test_ambiguous_reciprocal_schedule_is_withheld(self):
        inputs = fixture()
        row = copy.deepcopy(inputs[1]["teams"]["SF"]["schedule"][0])
        row["date"] = lab.iso(lab.stamp(row["date"]) + timedelta(hours=1))
        inputs[1]["teams"]["SF"]["schedule"].append(row)
        result = report(inputs)
        self.assertEqual(result["schedule"]["ambiguousGames"], 1)
        self.assertEqual(result["evaluation"]["eligibleForecasts"], 0)

    def test_nflverse_la_id_maps_to_published_lar_team(self):
        rows = {team: {"schedule": [{"id": "2026_01_SF_LA", "espnId": "401000001", "date": "2026-12-07T12:00:00Z", "opponent": opponent, "completed": True}]}
                for team, opponent in (("SF", "LAR"), ("LAR", "SF"))}
        schedule, status = lab.verified_schedule({"schemaVersion": 1, "ok": True, "generatedAt": lab.iso(NOW), "teams": rows}, NOW)
        self.assertEqual(status["verifiedGames"], 1)
        self.assertEqual(schedule["401000001"]["teams"], ("LAR", "SF"))

    def test_multiple_espn_ids_for_one_league_game_are_withheld(self):
        inputs = fixture()
        for team in inputs[1]["teams"].values():
            duplicate = copy.deepcopy(team["schedule"][0])
            duplicate["espnId"] = "401000002"
            team["schedule"].append(duplicate)
        result = report(inputs)
        self.assertEqual(result["schedule"]["verifiedGames"], 0)
        self.assertEqual(result["schedule"]["ambiguousGames"], 2)

    def test_future_generated_context_is_unavailable(self):
        inputs = fixture(6)
        inputs[1]["generatedAt"] = lab.iso(NOW + timedelta(seconds=1))
        self.assertEqual(report(inputs)["schedule"]["verifiedGames"], 0)
        inputs = fixture(6)
        inputs[2]["generatedAt"] = lab.iso(NOW + timedelta(seconds=1))
        self.assertEqual(report(inputs)["coverage"]["playerCoverage"]["RB"]["fiveGameUsageWindows"], 0)

    def test_completed_game_later_than_its_source_generation_is_withheld(self):
        inputs = fixture()
        inputs[1]["generatedAt"] = lab.iso(NOW - timedelta(days=4))
        result = report(inputs)
        self.assertEqual(result["schedule"]["verifiedGames"], 0)
        self.assertEqual(result["schedule"]["ambiguousGames"], 1)
        self.assertEqual(result["evaluation"]["eligibleForecasts"], 0)


class ReportContractTests(unittest.TestCase):
    def test_four_category_summary_is_bounded_and_has_cutoffs(self):
        merged = None
        for index, position in enumerate(lab.PRIMARY):
            inputs = fixture(position=position)
            for original_key, record in list(inputs[0]["forecasts"].items()):
                record["athleteId"] = str(3000 + index)
                record["player_id"] = f"00-{index + 1:07d}"
                record["id"] = "|".join((record["gameId"], record["athleteId"], record["model"]))
                rehash(record)
                inputs[0]["forecasts"].pop(original_key)
                inputs[0]["forecasts"][record["id"]] = record
                inputs[0]["outcomes"][record["id"]] = inputs[0]["outcomes"].pop(original_key)
            if merged is None:
                merged = inputs
            else:
                for key in ("forecasts", "outcomes"):
                    merged[0][key].update(inputs[0][key])
        summary = lab.compact_summary(report(merged))
        self.assertEqual(len(summary["pairedComparisons"]), 4)
        self.assertLessEqual(len(json.dumps(summary, separators=(",", ":")).encode()), 3000)
        self.assertEqual(summary["sourceCommit"], COMMIT)
        self.assertEqual(summary["generatedAt"], lab.iso(NOW, timespec="milliseconds"))
        self.assertTrue(all(p["lastKickoff"] and p["latestEvaluation"] for p in summary["pairedComparisons"]))
        self.assertIn("do not authenticate", summary["limits"])

    def test_report_is_deterministic_and_does_not_mutate_input(self):
        inputs = fixture(6)
        original = copy.deepcopy(inputs)
        first, second = report(inputs), report(inputs)
        self.assertEqual(first, second)
        self.assertEqual(inputs, original)

    def test_generated_at_uses_milliseconds_without_rewriting_source_precision(self):
        inputs = fixture()
        at = NOW.replace(microsecond=123456)
        result = lab.build_report(*inputs, now=at, source_commit=COMMIT)
        self.assertEqual(result["generatedAt"], "2026-12-10T12:00:00.123Z")
        self.assertEqual(lab.compact_summary(result)["generatedAt"], result["generatedAt"])
        self.assertEqual(lab.iso(at), "2026-12-10T12:00:00.123456Z")

    def test_duplicate_json_keys_and_symlink_sources_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "data").mkdir()
            target = root / lab.FILES["ledger"][0]
            target.write_text('{"version":1,"version":1}')
            value, info = lab.read_source(root, "ledger")
            self.assertIsNone(value)
            self.assertEqual(info["status"], "unavailable")
            target.unlink()
            outside = root / "source.json"
            outside.write_text('{}')
            target.symlink_to(outside)
            self.assertIsNone(lab.read_source(root, "ledger")[0])

    def test_output_replaces_links_without_mutating_their_targets(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original = root / "forecast.json"
            original.write_text('never change this forecast')
            output = root / "reports"
            output.mkdir()
            os.link(original, output / "analytics-report.json")
            (output / "analytics-report.md").symlink_to(original)
            lab.write_report(report(fixture()), output)
            self.assertEqual(original.read_text(), 'never change this forecast')
            summary = json.loads((output / "analytics-summary.json").read_text())
            self.assertEqual(summary["schemaVersion"], 1)
            self.assertFalse((output / "analytics-report.md").is_symlink())

    def test_workflow_commit_takes_precedence(self):
        with patch.dict(os.environ, {"GITHUB_SHA": COMMIT}):
            self.assertEqual(lab.source_commit(Path("/does-not-exist")), COMMIT)


if __name__ == "__main__":
    unittest.main()
