#!/usr/bin/env python3
"""Read-only evidence for the improvement bot. Python standard library only.

Recompute an explicitly scoped evaluation from existing frozen records; never
fetch, train, tune, promote, or rewrite a forecast. Descriptive current box-score
windows are kept separate from the saved-pregame evaluation.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import statistics
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
MODELS = ("v2.1-tracked-1", "workload-trial-1")
PRIMARY = {"QB": "passing_yards", "RB": "scrimmage_yards", "WR": "receiving_yards", "TE": "receiving_yards"}
PLAYER_METRICS = {"QB": "passingYards", "RB": "scrimmageYards", "WR": "receivingYards", "TE": "receivingYards"}
TEAMS = set("ARI ATL BAL BUF CAR CHI CIN CLE DAL DEN DET GB HOU IND JAX KC LAC LAR LV MIA MIN NE NO NYG NYJ PHI PIT SEA SF TB TEN WAS".split())
FILES = {"ledger": ("data/projection-trial-ledger.json", 8 * 1024 * 1024),
         "defense": ("data/team-defense.json", 4 * 1024 * 1024),
         "players": ("data/defense-players.json", 4 * 1024 * 1024)}
MAX_FORECASTS = 10000
MAX_PLAYERS = 3000
HEX64 = re.compile(r"[a-f0-9]{64}\Z")
TIMING_BASIS = ("Stored capture/source timestamps and frozen-record hashes, corroborated against the current published schedule. "
                "Hashes detect record changes; they do not authenticate historical publication time or independently archive the original kickoff/source availability. "
                "Actuals are ledger-stored graded outcomes, not a fresh independent retrieval. actualSourceHash is checked for presence/format only; the original source response is not stored here, so its hash cannot be rederived from the saved final metrics.")


def stamp(value):
    if not isinstance(value, str) or len(value) > 50:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt.astimezone(timezone.utc) if dt.tzinfo is not None else None
    except (ValueError, OverflowError):
        return None


def iso(value, timespec="auto"):
    return value.astimezone(timezone.utc).isoformat(timespec=timespec).replace("+00:00", "Z")


def number(value):
    # A million yards/opportunities in one NFL game is invalid input, and the
    # bound also prevents overflow when subtracting otherwise finite numbers.
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return None
    return float(value) if -1_000_000 <= value <= 1_000_000 and math.isfinite(value) else None


def hash_string(value):
    return isinstance(value, str) and HEX64.fullmatch(value) is not None


def frozen_hash(record):
    # Exactly the producer's canonicalization, including its default separators.
    return hashlib.sha256(json.dumps({k: v for k, v in record.items() if k != "forecastHash"},
                                    sort_keys=True, allow_nan=False).encode()).hexdigest()


def no_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate_json_key")
        result[key] = value
    return result


def read_source(root, key):
    relative, limit = FILES[key]
    file = root / relative
    root_real = root.resolve()
    try:
        stat = file.lstat()
        if file.is_symlink() or not file.is_file() or stat.st_nlink != 1 or stat.st_size > limit or not file.resolve().is_relative_to(root_real):
            raise ValueError("unsafe_or_oversized_source")
        raw = file.read_bytes()
        value = json.loads(raw.decode("utf-8"), object_pairs_hook=no_duplicate_keys,
                           parse_constant=lambda _: (_ for _ in ()).throw(ValueError("nonfinite_json")))
        if not isinstance(value, dict):
            raise ValueError("invalid_source_shape")
        metadata = {"path": relative, "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(), "status": "read"}
        if stamp(value.get("generatedAt")):
            metadata["generatedAt"] = iso(stamp(value["generatedAt"]))
        if isinstance(value.get("through"), str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value["through"]):
            metadata["throughDate"] = value["through"]
        return value, metadata
    except (OSError, ValueError, UnicodeError, RecursionError):
        return None, {"path": relative, "status": "unavailable", "reason": "Missing, unsafe, oversized or malformed source."}


def verified_schedule(defense, now=None):
    """Require reciprocal team rows; conflicting duplicate IDs are withheld."""
    if not isinstance(defense, dict) or defense.get("ok") is not True or defense.get("schemaVersion") != 1 or not isinstance(defense.get("teams"), dict) or len(defense["teams"]) > 32:
        return {}, {"status": "unavailable", "verifiedGames": 0, "ambiguousGames": 0}
    generated = stamp(defense.get("generatedAt"))
    if not generated or (now and generated > now):
        return {}, {"status": "unavailable", "verifiedGames": 0, "ambiguousGames": 0}
    rows = defaultdict(dict)
    bad = set()
    for team, data in defense["teams"].items():
        if team not in TEAMS or not isinstance(data, dict) or not isinstance(data.get("schedule"), list) or len(data["schedule"]) > 64:
            return {}, {"status": "unavailable", "verifiedGames": 0, "ambiguousGames": 0}
        for row in data["schedule"]:
            if not isinstance(row, dict):
                continue
            gid = row.get("espnId")
            date = stamp(row.get("date"))
            if not isinstance(gid, str) or not re.fullmatch(r"[1-9]\d{4,14}", gid) or not date or not isinstance(row.get("opponent"), str) or row.get("opponent") not in TEAMS or row.get("opponent") == team or not isinstance(row.get("completed"), bool) or not isinstance(row.get("id"), str):
                continue
            parts = row["id"].split("_")
            # nflverse's league game ID uses LA; the published team map uses LAR.
            if len(parts) != 4 or not re.fullmatch(r"\d{4}", parts[0]) or not re.fullmatch(r"\d{2}", parts[1]) or {"LAR" if p == "LA" else p for p in parts[2:]} != {team, row["opponent"]}:
                continue
            if row["completed"] and date > generated:
                bad.add(gid)
                continue
            item = {"kickoff": date, "opponent": row["opponent"], "completed": row["completed"], "id": row["id"]}
            if team in rows[gid] and rows[gid][team] != item:
                bad.add(gid)
            rows[gid][team] = item
    result = {}
    for gid, teams in rows.items():
        if gid in bad or len(teams) != 2:
            bad.add(gid)
            continue
        a, b = teams.values()
        if set(teams) != {a["opponent"], b["opponent"]} or a["kickoff"] != b["kickoff"] or a["id"] != b["id"] or a["completed"] != b["completed"]:
            bad.add(gid)
            continue
        result[gid] = {"kickoff": a["kickoff"], "completed": a["completed"], "teams": tuple(sorted(teams)), "id": a["id"], "espnId": gid}
    # A second ESPN ID for the same league game cannot silently replace it.
    league_ids = Counter(v["id"] for v in result.values())
    for gid in list(result):
        if league_ids[result[gid]["id"]] != 1:
            bad.add(gid)
            del result[gid]
    return result, {"status": "available" if result else "unavailable", "verifiedGames": len(result), "ambiguousGames": len(bad)}


def evaluate_saved(ledger, schedule, now):
    exclusions = Counter()
    observations = []
    if not isinstance(ledger, dict) or ledger.get("version") != 1 or not isinstance(ledger.get("forecasts"), dict) or not isinstance(ledger.get("outcomes"), dict) or len(ledger["forecasts"]) > MAX_FORECASTS or len(ledger["outcomes"]) > MAX_FORECASTS:
        return {"status": "not_ready", "reason": "A bounded version-1 frozen ledger is required.", "inputForecasts": 0, "eligibleForecasts": 0, "excluded": {}, "metrics": [], "pairedComparisons": [], "pairExclusions": {}, "timingBasis": TIMING_BASIS}
    forecasts = ledger["forecasts"]
    duplicate = Counter((r.get("gameId"), r.get("athleteId"), r.get("model")) for r in forecasts.values()
                        if isinstance(r, dict) and all(isinstance(r.get(k), str) for k in ("gameId", "athleteId", "model")))
    for key, rec in forecasts.items():
        if not isinstance(rec, dict):
            exclusions["invalid_record"] += 1
            continue
        model, position = rec.get("model"), rec.get("position")
        if model not in MODELS or not isinstance(position, str) or position not in PRIMARY:
            exclusions["unsupported_model_or_position"] += 1
            continue
        gid, athlete = rec.get("gameId"), rec.get("athleteId")
        if not isinstance(gid, str) or not re.fullmatch(r"[1-9]\d{4,14}", gid) or not isinstance(athlete, str) or not re.fullmatch(r"[1-9]\d{0,14}", athlete) or not isinstance(rec.get("player_id"), str) or not re.fullmatch(r"00-\d{7}", rec["player_id"]):
            exclusions["invalid_identity"] += 1
            continue
        if duplicate[(gid, athlete, model)] != 1:
            exclusions["duplicate_player_game_model"] += 1
            continue
        if rec.get("id") != key or key != "|".join((gid, athlete, model)):
            exclusions["record_id_mismatch"] += 1
            continue
        try:
            integrity = hash_string(rec.get("forecastHash")) and frozen_hash(rec) == rec["forecastHash"]
        except (ValueError, TypeError, RecursionError):
            integrity = False
        if not integrity:
            exclusions["frozen_hash_mismatch"] += 1
            continue
        if not hash_string(rec.get("sourceHash")) or rec.get("conditionalOnPlaying") is not True:
            exclusions["missing_capture_provenance"] += 1
            continue
        game = schedule.get(gid)
        if not game or rec.get("team") not in game["teams"] or rec.get("opponent") not in game["teams"] or rec.get("team") == rec.get("opponent"):
            exclusions["unverified_game_identity"] += 1
            continue
        kickoff, captured, source = (stamp(rec.get(k)) for k in ("kickoff", "recordedAt", "sourceGeneratedAt"))
        if not all((kickoff, captured, source)) or abs((kickoff - game["kickoff"]).total_seconds()) > 60:
            exclusions["unverified_capture_timing"] += 1
            continue
        earliest = min(kickoff, game["kickoff"])
        if captured >= earliest or (earliest - captured).total_seconds() <= 300 or captured > now or source > captured or (captured - source).total_seconds() > 3 * 3600:
            exclusions["late_or_invalid_capture"] += 1
            continue
        outcome = ledger["outcomes"].get(key)
        if not game["completed"] or game["kickoff"] > now or not isinstance(outcome, dict) or outcome.get("status") != "FINAL":
            exclusions["not_final"] += 1
            continue
        evaluated = stamp(outcome.get("evaluatedAt"))
        if not evaluated or evaluated <= game["kickoff"] or evaluated > now or not hash_string(outcome.get("actualSourceHash")):
            exclusions["invalid_outcome_provenance"] += 1
            continue
        metric = PRIMARY[position]
        predicted = number((rec.get("predictions") or {}).get(metric)) if isinstance(rec.get("predictions"), dict) else None
        actual_entry = (outcome.get("metrics") or {}).get(metric) if isinstance(outcome.get("metrics"), dict) else None
        if predicted is None:
            exclusions["missing_primary_forecast"] += 1
            continue
        actual = number(actual_entry.get("actual")) if isinstance(actual_entry, dict) else None
        if not isinstance(actual_entry, dict) or actual_entry.get("status") != "GRADED" or actual is None:
            exclusions["missing_primary_actual"] += 1
            continue
        if number(actual_entry.get("prediction")) != predicted:
            exclusions["outcome_forecast_mismatch"] += 1
            continue
        observations.append({"model": model, "position": position, "metric": metric, "gameId": gid,
                             "athleteId": athlete, "playerId": rec["player_id"], "team": rec["team"], "opponent": rec["opponent"],
                             "prediction": predicted, "actual": actual, "captured": captured, "sourceGenerated": source, "kickoff": game["kickoff"], "evaluated": evaluated})
    groups = defaultdict(list)
    for row in observations:
        groups[(row["model"], row["position"], row["metric"])].append(row)
    metrics = []
    for (model, position, metric), rows in sorted(groups.items()):
        errors = [r["actual"] - r["prediction"] for r in rows]
        metrics.append({"model": model, "position": position, "metric": metric, "n": len(rows),
                        "uniqueGames": len({r["gameId"] for r in rows}), "uniquePlayers": len({r["athleteId"] for r in rows}),
                        "mae": round(statistics.mean(abs(x) for x in errors), 4),
                        "biasActualMinusPredicted": round(statistics.mean(errors), 4),
                        "medianAbsoluteError": round(statistics.median(abs(x) for x in errors), 4),
                        "firstKickoff": iso(min(r["kickoff"] for r in rows)), "lastKickoff": iso(max(r["kickoff"] for r in rows)),
                        "latestCapture": iso(max(r["captured"] for r in rows)), "latestForecastSource": iso(max(r["sourceGenerated"] for r in rows)),
                        "latestEvaluation": iso(max(r["evaluated"] for r in rows))})
    pairs, pair_exclusions = defaultdict(list), Counter()
    indexed = {(r["gameId"], r["athleteId"], r["model"]): r for r in observations}
    for row in observations:
        if row["model"] != MODELS[1]:
            continue
        baseline = indexed.get((row["gameId"], row["athleteId"], MODELS[0]))
        if baseline is None:
            pair_exclusions["no_eligible_baseline"] += 1
            continue
        if any(row[k] != baseline[k] for k in ("playerId", "position", "metric", "team", "opponent", "kickoff")):
            pair_exclusions["identity_conflict"] += 1
            continue
        if abs((row["captured"] - baseline["captured"]).total_seconds()) > 300:
            pair_exclusions["captures_more_than_five_minutes_apart"] += 1
            continue
        if row["actual"] != baseline["actual"]:
            pair_exclusions["conflicting_actuals"] += 1
            continue
        pairs[(row["position"], row["metric"])].append((row, baseline))
    paired = []
    for (position, metric), rows in sorted(pairs.items()):
        trial = statistics.mean(abs(a["actual"] - a["prediction"]) for a, _ in rows)
        baseline = statistics.mean(abs(b["actual"] - b["prediction"]) for _, b in rows)
        games = len({a["gameId"] for a, _ in rows})
        paired.append({"position": position, "metric": metric, "n": len(rows), "uniqueGames": games,
                       "uniquePlayers": len({a["athleteId"] for a, _ in rows}), "trialModel": MODELS[1], "baselineModel": MODELS[0],
                       "trialMAE": round(trial, 4), "baselineMAE": round(baseline, 4),
                       "trialMinusBaselineMAE": round(trial - baseline, 4),
                       "sampleStatus": "small_sample" if len(rows) < 30 or games < 5 else "descriptive_evidence",
                       "firstKickoff": iso(min(a["kickoff"] for a, _ in rows)), "lastKickoff": iso(max(a["kickoff"] for a, _ in rows)),
                       "latestCapture": iso(max(max(a["captured"], b["captured"]) for a, b in rows)),
                       "latestForecastSource": iso(max(max(a["sourceGenerated"], b["sourceGenerated"]) for a, b in rows)),
                       "latestEvaluation": iso(max(max(a["evaluated"], b["evaluated"]) for a, b in rows))})
    return {"status": "available" if observations else "not_ready", "inputForecasts": len(forecasts),
            "eligibleForecasts": len(observations), "excluded": dict(sorted(exclusions.items())), "metrics": metrics,
            "pairedComparisons": paired, "pairExclusions": dict(sorted(pair_exclusions.items())), "timingBasis": TIMING_BASIS,
            "cutoffBasis": "Each metric gives first/last kickoff, latest forecast source/capture, and latest stored final-result evaluation. The result evaluation time is not an independently authenticated publication time.",
            "limits": ["Conditional on an explicitly graded statistical appearance; missing outcomes and DNPs are excluded, never zero.",
                       "Only four primary yardage categories are evaluated. Different positions and units are not pooled.",
                       "Repeated players and teammates are correlated. These descriptive errors are not a significance test or a promise of better future accuracy.",
                       "small_sample is a display flag (fewer than 30 pairs or five games), not a validated acceptance rule. Every position remains descriptive.",
                       "The baseline is the existing saved standard model, not a newly reconstructed last-five average. Current corrected history is not an archived pregame baseline."]}


def descriptive_coverage(defense, players, schedule, now):
    completed = {v["id"]: v for v in schedule.values() if v["completed"] and v["kickoff"] <= now}
    defense_rows, invalid, invalid_games = [], 0, 0
    if isinstance(defense, dict) and isinstance(defense.get("teams"), dict):
        for team, item in sorted(defense["teams"].items()):
            games = item.get("games") if isinstance(item, dict) else None
            if team not in TEAMS or not isinstance(games, list) or len(games) > 64:
                continue
            ids = Counter(r.get("id") for r in games if isinstance(r, dict) and isinstance(r.get("id"), str))
            indexed = {r["id"]: r for r in games if isinstance(r, dict) and isinstance(r.get("id"), str)}
            expected = sorted((g for g in completed.values() if team in g["teams"]), key=lambda g: g["kickoff"])[-6:]
            for position, field in PLAYER_METRICS.items():
                accepted = []
                for game in expected:
                    row = indexed.get(game["id"], {})
                    identity_ok = ids[game["id"]] == 1 and row.get("espnId") == game["espnId"] and row.get("opponent") in game["teams"] and row.get("opponent") != team
                    value = number(row["values"].get(position + "_" + field)) if identity_ok and isinstance(row.get("values"), dict) else None
                    accepted.append((game["kickoff"], value))
                recent = accepted
                if len(recent) != 6 or any(v is None for _, v in recent):
                    continue
                earlier, latest = statistics.mean(v for _, v in recent[:3]), statistics.mean(v for _, v in recent[3:])
                defense_rows.append({"team": team, "position": position, "metric": position + "_" + field,
                                     "previous3Mean": round(earlier, 2), "latest3Mean": round(latest, 2), "previousN": 3, "latestN": 3,
                                     "change": round(latest - earlier, 2), "changePct": round((latest - earlier) / earlier * 100, 2) if earlier != 0 else None,
                                     "fromKickoff": iso(recent[0][0]),
                                     "throughKickoff": iso(recent[-1][0])})
    player_counts = {p: {"players": 0, "fiveGameYardageWindows": 0, "fiveGameUsageWindows": 0} for p in PRIMARY}
    player_generated = stamp(players.get("generatedAt")) if isinstance(players, dict) else None
    if isinstance(players, dict) and players.get("ok") is True and players.get("schemaVersion") == 1 and player_generated and player_generated <= now and isinstance(players.get("players"), dict) and len(players["players"]) <= MAX_PLAYERS:
        for key, player in players["players"].items():
            if not isinstance(player, dict) or not isinstance(key, str) or not re.fullmatch(r"00-\d{7}", key) or player.get("id") != key or not isinstance(player.get("position"), str) or player.get("position") not in PRIMARY or not isinstance(player.get("games"), list) or len(player["games"]) > 128:
                invalid += 1
                continue
            position = player["position"]
            player_counts[position]["players"] += 1
            rows = player["games"]
            ids = Counter(r.get("id") for r in rows if isinstance(r, dict) and isinstance(r.get("id"), str))
            valid, unknown = [], False
            for row in rows:
                game = completed.get(row.get("id")) if isinstance(row, dict) and isinstance(row.get("id"), str) else None
                if not game:
                    unknown = True
                    invalid_games += 1
                    continue
                identity_ok = ids[row["id"]] == 1 and row.get("team") in game["teams"] and row.get("opponent") in game["teams"] and row.get("team") != row.get("opponent") and isinstance(row.get("values"), dict)
                if not identity_ok:
                    invalid_games += 1
                valid.append((game["kickoff"], row["values"] if identity_ok else {}))
            window = [r for _, r in sorted(valid, key=lambda r: r[0])[-5:]]
            if not unknown and len(window) == 5 and all(number(r.get(PLAYER_METRICS[position])) is not None for r in window):
                player_counts[position]["fiveGameYardageWindows"] += 1
            usage = "carries" if position == "RB" else "targets" if position in ("WR", "TE") else None
            if not unknown and usage and len(window) == 5 and all(number(r.get(usage)) is not None and number(r.get(usage)) >= 0 for r in window):
                player_counts[position]["fiveGameUsageWindows"] += 1
    top = sorted(defense_rows, key=lambda r: (-abs(r["changePct"] or 0), r["team"], r["position"]))[:8]
    return {"defenseTrendWindows": len(defense_rows), "defenseTeamsWithWindows": len({r["team"] for r in defense_rows}),
            "defenseWindowsByPosition": dict(Counter(r["position"] for r in defense_rows)), "largestDescriptiveChanges": top,
            "playerCoverage": player_counts, "invalidPlayerEntries": invalid, "invalidPlayerGameEntries": invalid_games,
            "defenseSourceGeneratedAt": iso(stamp(defense["generatedAt"])) if isinstance(defense, dict) and stamp(defense.get("generatedAt")) else None,
            "playerSourceGeneratedAt": iso(player_generated) if player_generated else None,
            "throughKickoff": iso(max(v["kickoff"] for v in completed.values())) if completed else None,
            "limitations": ["Current corrected box scores are descriptive inputs, not archived pregame features for replaying old forecasts.",
                            "Defense compares the latest three completed games with the preceding three. Opponent quality and workload are not adjusted.",
                            "Published player appearances are not starts or all active games. Quarterback pass-attempt coverage is unavailable in this source."]}


def opportunities(evaluation, coverage):
    pairs = evaluation["pairedComparisons"]
    total_pairs = sum(r["n"] for r in pairs)
    usage = sum(v["fiveGameUsageWindows"] for v in coverage["playerCoverage"].values())
    return [
        {"id": "saved-model-comparison", "priority": 100, "title": "Show how the two saved estimates compare on the same player games",
         "status": "evidence_available" if total_pairs else "not_ready", "evidence": {"pairedPlayerGames": total_pairs, "categories": len(pairs)},
         "nextStep": "Review primary-yardage errors and sample sizes by position; separately test a user-facing explanation before changing any model.",
         "gate": "No model tuning or promotion from this descriptive sample. Require an untouched future holdout and uncertainty analysis."},
        {"id": "defense-position-trend", "priority": 85, "title": "Explain recent defense performance against each position",
         "status": "coverage_available" if coverage["defenseTrendWindows"] else "not_ready",
         "evidence": {"sixGameTeamPositionWindows": coverage["defenseTrendWindows"], "teams": coverage["defenseTeamsWithWindows"]},
         "nextStep": "Prototype latest-three versus previous-three context with both sample sizes visible.",
         "gate": "Descriptive only; validate workload/opponent adjustment on time-separated data before using a trend as a prediction multiplier."},
        {"id": "usage-versus-efficiency", "priority": 80, "title": "Separate usage changes from yardage changes",
         "status": "coverage_available" if usage else "not_ready", "evidence": {"fiveGameUsageWindows": usage},
         "nextStep": "Explore carries for running backs and targets for receivers/tight ends beside recent yardage, preserving missing values.",
         "gate": "Verify roster/role changes and opportunity definitions; this source has no quarterback pass-attempt field."},
    ]


def build_report(ledger, defense, players, now=None, source_commit="unavailable", provenance=None):
    now = now or datetime.now(timezone.utc)
    schedule, schedule_status = verified_schedule(defense, now)
    evaluation = evaluate_saved(ledger, schedule, now)
    coverage = descriptive_coverage(defense, players, schedule, now)
    missing = []
    if not schedule:
        missing.append("A dated team-defense source with reciprocal, consistent game IDs and kickoff times.")
    if not evaluation["eligibleForecasts"]:
        missing.append("Frozen pregame records with valid source/capture hashes, timestamps, identities and explicitly graded final primary-yardage actuals.")
    if not evaluation["pairedComparisons"]:
        missing.append("At least one same-player/game result for both saved models, with matching actuals and captures within five minutes.")
    report = {"schemaVersion": 1, "generatedAt": iso(now, timespec="milliseconds"), "sourceCommit": source_commit,
              "status": "available" if evaluation["pairedComparisons"] else "not_ready", "missingInputs": missing,
              "purpose": "Read-only analytics evidence and next-step priorities. Does not change production forecasts or the live website.",
              "provenance": provenance or [], "schedule": schedule_status, "evaluation": evaluation, "coverage": coverage,
              "opportunities": opportunities(evaluation, coverage), "networkRequests": 0, "modelRequests": 0, "autoPromoted": False}
    return report


def compact_summary(report):
    e, c = report["evaluation"], report["coverage"]
    summary = {"schemaVersion": 1, "generatedAt": report["generatedAt"], "sourceCommit": report["sourceCommit"], "status": report["status"],
               "eligibleForecasts": e["eligibleForecasts"], "excludedForecasts": sum(e["excluded"].values()),
               "missingInputs": report["missingInputs"],
               "pairedComparisons": [{k: r[k] for k in ("position", "metric", "n", "uniqueGames", "trialMAE", "baselineMAE", "sampleStatus", "lastKickoff", "latestEvaluation")} for r in e["pairedComparisons"]],
               "coverage": {"defenseTrendWindows": c["defenseTrendWindows"], "playerUsageWindows": sum(x["fiveGameUsageWindows"] for x in c["playerCoverage"].values()),
                            "throughKickoff": c["throughKickoff"], "defenseSourceGeneratedAt": c["defenseSourceGeneratedAt"], "playerSourceGeneratedAt": c["playerSourceGeneratedAt"]},
               "opportunities": [{"id": o["id"], "priority": o["priority"], "status": o["status"], "evidence": o["evidence"]} for o in report["opportunities"]],
               "limits": "Stored timestamps/hash integrity do not authenticate original publication time. Actuals are ledger-stored graded outcomes; actualSourceHash is format-checked only, not rederived or independently retrieved. Pairs match actuals/captures within five minutes and are conditional on graded appearances. All positions are descriptive; small_sample is only a display flag. Current box scores are not archived replay inputs. No new model, statistical superiority, live feature or promotion is established. Current edit scope may explain only existing function fields."}
    if len(json.dumps(summary, separators=(",", ":")).encode()) > 3000:
        raise ValueError("summary_too_large")
    return summary


def markdown(report):
    e, c = report["evaluation"], report["coverage"]
    lines = ["# Gridiron analytics lab", "", f"Status: **{report['status']}**. Generated {report['generatedAt']}.",
             f"Source commit: `{report['sourceCommit']}`.", "", report["purpose"], "", "## Saved pregame evaluation", "",
             f"{e['eligibleForecasts']} of {e['inputForecasts']} forecast records passed the timing, identity, integrity and primary-outcome checks.", "",
             "Only matched yardage categories are compared. Lower mean absolute error (MAE) is better on this historical sample; no superiority or future-performance claim is made.", "",
             "| Position / metric | Paired rows | Games | Trial MAE | Standard MAE | Trial minus standard | Latest kickoff |",
             "|---|---:|---:|---:|---:|---:|---|"]
    for row in e["pairedComparisons"]:
        lines.append(f"| {row['position']} / {row['metric']} | {row['n']} | {row['uniqueGames']} | {row['trialMAE']:.2f} | {row['baselineMAE']:.2f} | {row['trialMinusBaselineMAE']:+.2f} | {row['lastKickoff']} |")
    if not e["pairedComparisons"]:
        lines += ["", "**Not ready for a paired comparison:** eligible matched final results for both saved models are required."]
    if report["missingInputs"]:
        lines += ["", "Required inputs:", "", *["- " + item for item in report["missingInputs"]]]
    lines += ["", "### Excluded records", ""]
    lines += [f"- {name}: {count}" for name, count in e["excluded"].items()] or ["- None."]
    lines += ["", "### Pair exclusions", ""]
    lines += [f"- {name}: {count}" for name, count in e["pairExclusions"].items()] or ["- None."]
    lines += ["", "### Timing and interpretation", "", TIMING_BASIS, "",
              "The JSON report includes first/last kickoff and latest source, capture and result-evaluation timestamps for every metric. Result evaluation is when the stored final result was checked, not an independently established first-publication time.", ""]
    lines += ["- " + item for item in e.get("limits", [])]
    lines += ["", "## Current descriptive coverage", "",
              f"Defense: {c['defenseTrendWindows']} team/position windows across {c['defenseTeamsWithWindows']} teams, each requiring six completed games. Latest source kickoff: {c['throughKickoff'] or 'unavailable'}.", "",
              f"Defense source generated: {c['defenseSourceGeneratedAt'] or 'unavailable'}. Player source generated: {c['playerSourceGeneratedAt'] or 'unavailable'}.", "",
              "| Position | Players in source | Five-game yardage windows | Five-game usage windows |", "|---|---:|---:|---:|"]
    for p, row in c["playerCoverage"].items():
        lines.append(f"| {p} | {row['players']} | {row['fiveGameYardageWindows']} | {row['fiveGameUsageWindows']} |")
    lines += ["", *["- " + item for item in c["limitations"]], "", "## Prioritized research opportunities", ""]
    for o in report["opportunities"]:
        lines += [f"### {o['priority']}. {o['title']}", "", f"Status: **{o['status']}**. Evidence: `{json.dumps(o['evidence'], sort_keys=True)}`.", "", o["nextStep"], "", "Before shipping: " + o["gate"], ""]
    lines += ["## Provenance", "", "| Repository source | Read status | Source generated | Through date | SHA-256 |", "|---|---|---|---|---|"]
    for p in report["provenance"]:
        lines.append(f"| `{p['path']}` | {p['status']} | {p.get('generatedAt', 'record-level timestamps')} | {p.get('throughDate', 'record-level cutoffs')} | `{p.get('sha256', 'unavailable')}` |")
    lines += ["", "No network or AI request is made by this lab. Reports are artifacts; existing forecasts, results and models remain read-only.", ""]
    return "\n".join(lines)


def write_report(report, output_dir):
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    if output_dir.is_symlink():
        raise ValueError("unsafe_output_directory")
    for name, content in [("analytics-report.json", json.dumps(report, indent=2, allow_nan=False) + "\n"),
                          ("analytics-report.md", markdown(report)),
                          ("analytics-summary.json", json.dumps(compact_summary(report), separators=(",", ":"), allow_nan=False) + "\n")]:
        # Replacement never follows or truncates an existing symlink/hardlink.
        temp_name = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=output_dir, delete=False) as stream:
                temp_name = stream.name
                stream.write(content)
            os.replace(temp_name, output_dir / name)
        finally:
            if temp_name and os.path.exists(temp_name):
                os.unlink(temp_name)


def source_commit(root):
    value = os.environ.get("GITHUB_SHA", "")
    if re.fullmatch(r"[a-f0-9]{40}", value):
        return value
    try:
        value = subprocess.run(["git", "rev-parse", "HEAD"], cwd=root, check=True, capture_output=True, text=True, timeout=5).stdout.strip()
        return value if re.fullmatch(r"[a-f0-9]{40}", value) else "unavailable"
    except (OSError, subprocess.SubprocessError):
        return "unavailable"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--output-dir", type=Path, default=Path("improvement-report"))
    args = parser.parse_args()
    data, provenance = {}, []
    for key in FILES:
        data[key], info = read_source(args.root, key)
        provenance.append(info)
    report = build_report(**data, source_commit=source_commit(args.root), provenance=provenance)
    write_report(report, args.output_dir)
    print(json.dumps({"status": report["status"], "eligibleForecasts": report["evaluation"]["eligibleForecasts"],
                      "pairedCategories": len(report["evaluation"]["pairedComparisons"]), "opportunities": len(report["opportunities"]),
                      "networkRequests": 0, "modelRequests": 0}))


if __name__ == "__main__":
    main()
