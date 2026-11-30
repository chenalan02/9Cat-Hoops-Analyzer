from concurrent.futures import ThreadPoolExecutor

import numpy as np

from backend.services.lineup_solver import (
    calculate_weekly_player_games,
    get_league_roster_slots,
    resolve_matchup_window,
    solve_optimal_lineup,
)
from backend.services.live_scoreboard import (
    get_live_game_progress,
    summarize_live_progress,
)
from backend.services.stats_utils import (
    build_inactive_players,
    get_safe_player_stats,
    normalize_nba_team,
    parse_iso_date,
    player_ratio_moments,
    prob_positive,
    ratio_mean_and_var,
)
from backend.services.yahoo_client import (
    get_live_team_stats,
    get_matchup_week_bounds,
    resolve_league_key,
)

_COUNTING_STATS = ("pts", "reb", "ast", "stl", "blk", "tov", "fg3m")
_EFFICIENCY_STATS = ("fg", "ft")


def _get_game_remaining_fraction(
    date_str: str,
    date_start_str: str,
    game_info: dict | None,
    live_progress_by_date: dict | None,
) -> float:
    team_norm = (game_info or {}).get("team_normalized") or normalize_nba_team((game_info or {}).get("team"))
    team_live = ((live_progress_by_date or {}).get(date_str) or {}).get(team_norm)
    if team_live is not None:
        return max(0.0, min(1.0, float(team_live.get("remaining_fraction", 1.0))))
    if date_str < date_start_str:
        return 0.0
    return 1.0


def build_accumulated_stats(scoreboard1, scoreboard2, any_live_games, live_adjustment=None):
    categories = [
        ("pts", True),
        ("reb", True),
        ("ast", True),
        ("stl", True),
        ("blk", True),
        ("tov", False),
        ("fg3m", True),
    ]

    t1_wins = 0
    t2_wins = 0
    ties = 0
    cat_comparison = {}

    for cat, higher_better in categories:
        v1 = scoreboard1.get(cat, 0.0)
        v2 = scoreboard2.get(cat, 0.0)
        if v1 == v2:
            ties += 1
            leader = "tie"
        elif (v1 > v2 and higher_better) or (v1 < v2 and not higher_better):
            t1_wins += 1
            leader = "team1"
        else:
            t2_wins += 1
            leader = "team2"
        cat_comparison[cat] = {"team1": v1, "team2": v2, "leader": leader}

    for eff in _EFFICIENCY_STATS:
        t1_m = scoreboard1.get(f"{eff}m", 0.0)
        t1_a = scoreboard1.get(f"{eff}a", 0.0)
        t2_m = scoreboard2.get(f"{eff}m", 0.0)
        t2_a = scoreboard2.get(f"{eff}a", 0.0)
        t1_pct = t1_m / t1_a if t1_a > 0 else 0.0
        t2_pct = t2_m / t2_a if t2_a > 0 else 0.0

        if t1_pct == t2_pct:
            ties += 1
            leader = "tie"
        elif t1_pct > t2_pct:
            t1_wins += 1
            leader = "team1"
        else:
            t2_wins += 1
            leader = "team2"

        cat_comparison[f"{eff}%"] = {
            "team1": round(t1_pct, 4),
            "team2": round(t2_pct, 4),
            "team1_split": f"{int(t1_m)}/{int(t1_a)}",
            "team2_split": f"{int(t2_m)}/{int(t2_a)}",
            "leader": leader,
        }

    has_live_adj = bool(
        live_adjustment
        and (
            live_adjustment.get("in_progress_games", 0) > 0
            or live_adjustment.get("final_games_today", 0) > 0
        )
    )
    has_data = (
        any_live_games
        or has_live_adj
        or any(v > 0 for v in scoreboard1.values())
        or any(v > 0 for v in scoreboard2.values())
    )
    payload = {
        "team1": scoreboard1,
        "team2": scoreboard2,
        "categories": cat_comparison,
        "has_live_stats": has_data,
        "live_score": {
            "team1_wins": t1_wins,
            "team2_wins": t2_wins,
            "ties": ties,
        },
    }
    if live_adjustment is not None:
        payload["live_adjustment"] = live_adjustment
    return payload


def _fetch_live_matchup_context(
    yahoo_query,
    team1,
    team2,
    week_num,
    date_start,
    roster_positions,
    stats_source,
    nba_schedule,
    live_progress_by_date=None,
):
    date_start_str = parse_iso_date(date_start).isoformat()
    league_key = resolve_league_key(yahoo_query)
    week_start, week_end = get_matchup_week_bounds(yahoo_query, week_num, league_key)

    if live_progress_by_date is None:
        with ThreadPoolExecutor(max_workers=3) as executor:
            f1 = executor.submit(get_live_team_stats, yahoo_query, team1["team_id"], week_num, league_key)
            f2 = executor.submit(get_live_team_stats, yahoo_query, team2["team_id"], week_num, league_key)
            f_espn = executor.submit(get_live_game_progress, date_start, None, week_start)
            scoreboard1, live_games1 = f1.result()
            scoreboard2, live_games2 = f2.result()
            live_progress_by_date = f_espn.result()
    else:
        with ThreadPoolExecutor(max_workers=2) as executor:
            f1 = executor.submit(get_live_team_stats, yahoo_query, team1["team_id"], week_num, league_key)
            f2 = executor.submit(get_live_team_stats, yahoo_query, team2["team_id"], week_num, league_key)
            scoreboard1, live_games1 = f1.result()
            scoreboard2, live_games2 = f2.result()

    extra_dates = [
        d_str
        for d_str, day_map in (live_progress_by_date or {}).items()
        if d_str < date_start_str
        and any(
            info.get("state") == "in" and float(info.get("remaining_fraction") or 0.0) > 0.0
            for info in (day_map or {}).values()
        )
    ]

    optimal_lineups, team_schedules = solve_optimal_lineup(
        team1,
        team2,
        date_start,
        roster_positions,
        stats_source,
        nba_schedule,
        extra_dates=extra_dates,
        week_start=week_start,
        week_end=week_end,
    )
    players_dict = {player["name"]: player for player in (team1["players"] + team2["players"])}
    active_slots, _ = get_league_roster_slots(roster_positions)
    active_slots_set = set(active_slots)

    live_adjustment = summarize_live_progress(live_progress_by_date, date_start_str)
    any_live_games = live_games1 or live_games2 or bool(live_adjustment.get("in_progress_games", 0) > 0)
    accumulated_stats = build_accumulated_stats(
        scoreboard1,
        scoreboard2,
        any_live_games,
        live_adjustment=live_adjustment,
    )
    player_games = calculate_weekly_player_games(
        team1,
        team2,
        date_start,
        nba_schedule,
        live_progress_by_date=live_progress_by_date,
        week_start=week_start,
        week_end=week_end,
    )
    inactive_players = build_inactive_players(team1, team2, player_games)
    period_start, period_end = resolve_matchup_window(date_start_str, week_start, week_end)
    matchup_period = {
        "week_num": week_num,
        "week_start": period_start.isoformat(),
        "week_end": period_end.isoformat(),
        "num_days": (period_end - period_start).days + 1,
    }

    return (
        optimal_lineups,
        team_schedules,
        players_dict,
        active_slots_set,
        scoreboard1,
        scoreboard2,
        accumulated_stats,
        player_games,
        inactive_players,
        live_progress_by_date,
        live_adjustment,
        date_start_str,
        matchup_period,
    )


def _compute_analytical_result(
    optimal_lineups,
    team_schedules,
    players_dict,
    active_slots_set,
    scoreboard1,
    scoreboard2,
    live_progress_by_date,
    date_start_str,
    stats_source,
):
    all_dist_keys = list(_COUNTING_STATS) + ["fga", "fgm", "fta", "ftm"]
    agg_dists = {
        "team1": {stat: {"mu": 0, "var": 0} for stat in all_dist_keys},
        "team2": {stat: {"mu": 0, "var": 0} for stat in all_dist_keys},
    }
    for team_num in ("team1", "team2"):
        for stat in _EFFICIENCY_STATS:
            agg_dists[team_num][f"{stat}m"]["cov"] = 0.0

    for stat, value in scoreboard1.items():
        agg_dists["team1"][stat]["mu"] = value
    for stat, value in scoreboard2.items():
        agg_dists["team2"][stat]["mu"] = value

    for team_num in ("team1", "team2"):
        team_sched = team_schedules[team_num]
        for date, lineup in optimal_lineups[team_num].items():
            players_with_game = team_sched.get(date, {})
            for slot, player_name in lineup.items():
                if slot not in active_slots_set or player_name not in players_with_game:
                    continue

                rem_frac = _get_game_remaining_fraction(
                    date,
                    date_start_str,
                    players_with_game.get(player_name),
                    live_progress_by_date,
                )
                if rem_frac <= 0.0:
                    continue

                player_stats = get_safe_player_stats(players_dict[player_name], stats_source)
                for stat in _COUNTING_STATS:
                    agg_dists[team_num][stat]["mu"] += rem_frac * player_stats[f"mu_{stat}"]
                    agg_dists[team_num][stat]["var"] += rem_frac * player_stats[f"var_{stat}"]
                for stat in _EFFICIENCY_STATS:
                    eff_vm, va, cov_ma = player_ratio_moments(
                        player_stats[f"mu_{stat}m"],
                        player_stats[f"var_{stat}m"],
                        player_stats[f"mu_{stat}a"],
                        player_stats[f"var_{stat}a"],
                    )
                    agg_dists[team_num][f"{stat}a"]["mu"] += rem_frac * player_stats[f"mu_{stat}a"]
                    agg_dists[team_num][f"{stat}a"]["var"] += rem_frac * va
                    agg_dists[team_num][f"{stat}m"]["mu"] += rem_frac * player_stats[f"mu_{stat}m"]
                    agg_dists[team_num][f"{stat}m"]["var"] += rem_frac * eff_vm
                    agg_dists[team_num][f"{stat}m"]["cov"] += rem_frac * cov_ma

    win_probs = {}
    for cat in _COUNTING_STATS:
        diff_mu = agg_dists["team1"][cat]["mu"] - agg_dists["team2"][cat]["mu"]
        diff_var = agg_dists["team1"][cat]["var"] + agg_dists["team2"][cat]["var"]
        win_probs[cat] = prob_positive(-diff_mu if cat == "tov" else diff_mu, diff_var)

    for cat in _EFFICIENCY_STATS:
        t1_m = agg_dists["team1"][f"{cat}m"]["mu"]
        t1_mv = agg_dists["team1"][f"{cat}m"]["var"]
        t1_cov = agg_dists["team1"][f"{cat}m"]["cov"]
        t1_a = agg_dists["team1"][f"{cat}a"]["mu"]
        t1_av = agg_dists["team1"][f"{cat}a"]["var"]

        t2_m = agg_dists["team2"][f"{cat}m"]["mu"]
        t2_mv = agg_dists["team2"][f"{cat}m"]["var"]
        t2_cov = agg_dists["team2"][f"{cat}m"]["cov"]
        t2_a = agg_dists["team2"][f"{cat}a"]["mu"]
        t2_av = agg_dists["team2"][f"{cat}a"]["var"]

        t1_eff_mu, t1_eff_var = ratio_mean_and_var(t1_m, t1_mv, t1_a, t1_av, t1_cov)
        t2_eff_mu, t2_eff_var = ratio_mean_and_var(t2_m, t2_mv, t2_a, t2_av, t2_cov)

        agg_dists["team1"][f"{cat}%"] = {"mu": t1_eff_mu, "var": t1_eff_var}
        agg_dists["team2"][f"{cat}%"] = {"mu": t2_eff_mu, "var": t2_eff_var}

        diff_eff_var = max(t1_eff_var + t2_eff_var, 0.0)
        win_probs[f"{cat}%"] = prob_positive(t1_eff_mu - t2_eff_mu, diff_eff_var)

    return win_probs, agg_dists


def _compute_monte_carlo_result(
    optimal_lineups,
    team_schedules,
    players_dict,
    active_slots_set,
    scoreboard1,
    scoreboard2,
    live_progress_by_date,
    date_start_str,
    stats_source,
    n_sims=10000,
):
    sim_keys = list(_COUNTING_STATS) + [f"{s}a" for s in _EFFICIENCY_STATS] + [f"{s}m" for s in _EFFICIENCY_STATS]
    base_scores = {"team1": dict(scoreboard1), "team2": dict(scoreboard2)}
    sim_agg = {
        team: {stat: np.full(n_sims, base_scores[team].get(stat, 0.0), dtype=np.float64) for stat in sim_keys}
        for team in ("team1", "team2")
    }

    for team in ("team1", "team2"):
        team_sched = team_schedules[team]
        for date, lineup in optimal_lineups[team].items():
            players_with_game = team_sched.get(date, {})
            for slot, player_name in lineup.items():
                if slot not in active_slots_set or player_name not in players_with_game:
                    continue

                rem_frac = _get_game_remaining_fraction(
                    date,
                    date_start_str,
                    players_with_game.get(player_name),
                    live_progress_by_date,
                )
                if rem_frac <= 0.0:
                    continue

                player_stats = get_safe_player_stats(players_dict[player_name], stats_source)
                for stat in _COUNTING_STATS:
                    mu = rem_frac * player_stats[f"mu_{stat}"]
                    var = rem_frac * player_stats[f"var_{stat}"]
                    if mu <= 0:
                        continue
                    if var > mu:
                        p = mu / var
                        n = (mu ** 2) / (var - mu)
                        player_sim = np.random.negative_binomial(n, p, size=n_sims)
                    else:
                        player_sim = np.random.poisson(mu, size=n_sims)
                    sim_agg[team][stat] += player_sim

                for stat in _EFFICIENCY_STATS:
                    raw_a_mu = player_stats[f"mu_{stat}a"]
                    raw_a_var = player_stats[f"var_{stat}a"]
                    raw_m_mu = player_stats[f"mu_{stat}m"]
                    raw_m_var = player_stats[f"var_{stat}m"]

                    a_mu = rem_frac * raw_a_mu
                    a_var = rem_frac * raw_a_var
                    if a_mu <= 0:
                        continue

                    if a_var > a_mu:
                        p_a = a_mu / a_var
                        n_a = (a_mu ** 2) / (a_var - a_mu)
                        sim_attempts = np.random.negative_binomial(n_a, p_a, size=n_sims)
                    else:
                        sim_attempts = np.random.poisson(a_mu, size=n_sims)

                    p_mean = min(max(raw_m_mu / raw_a_mu, 0.0), 1.0) if raw_a_mu > 0 else 0.0
                    # Subtract Binomial sampling variance before extracting Beta shooting-skill variance.
                    binom_var = raw_a_mu * p_mean * (1.0 - p_mean)
                    denom = (raw_a_mu ** 2) + raw_a_var - raw_a_mu
                    if raw_a_mu > 0 and denom > 0:
                        excess_m_var = raw_m_var - ((p_mean ** 2) * raw_a_var) - binom_var
                        p_var = excess_m_var / denom if excess_m_var > 0 else 0.0
                    else:
                        p_var = 0.0

                    max_allowed_var = p_mean * (1 - p_mean)
                    if 0 < p_var < max_allowed_var:
                        nu = (max_allowed_var / p_var) - 1
                        sim_p = np.random.beta(p_mean * nu, (1 - p_mean) * nu, size=n_sims)
                    else:
                        sim_p = np.full(n_sims, p_mean)

                    sim_makes = np.random.binomial(n=sim_attempts.astype(int), p=sim_p)
                    sim_agg[team][f"{stat}a"] += sim_attempts
                    sim_agg[team][f"{stat}m"] += sim_makes

    win_counts = {}
    win_pcts = {}

    for cat in _COUNTING_STATS:
        win_counts[cat] = (
            sim_agg["team1"][cat] < sim_agg["team2"][cat]
            if cat == "tov"
            else sim_agg["team1"][cat] > sim_agg["team2"][cat]
        )
        win_pcts[cat] = float(np.sum(win_counts[cat]) / n_sims)

    for cat in _EFFICIENCY_STATS:
        t1_eff = sim_agg["team1"][f"{cat}m"] / np.where(sim_agg["team1"][f"{cat}a"] > 0, sim_agg["team1"][f"{cat}a"], 1)
        t2_eff = sim_agg["team2"][f"{cat}m"] / np.where(sim_agg["team2"][f"{cat}a"] > 0, sim_agg["team2"][f"{cat}a"], 1)
        win_counts[f"{cat}%"] = t1_eff > t2_eff
        win_pcts[f"{cat}%"] = float(np.sum(win_counts[f"{cat}%"]) / n_sims)

    all_cat_wins = np.array([win_counts[cat] for cat in list(_COUNTING_STATS) + [f"{s}%" for s in _EFFICIENCY_STATS]])
    win_pcts["matchup"] = float(np.sum(np.sum(all_cat_wins, axis=0) > 4) / n_sims)

    sim_avg = {
        team: {cat: float(np.mean(sim_agg[team][cat])) for cat in sim_keys}
        for team in ("team1", "team2")
    }
    return win_pcts, sim_avg


def matchup_analysis(
    yahoo_query,
    team1,
    team2,
    week_num,
    date_start,
    roster_positions,
    stats_source,
    nba_schedule,
    live_progress_by_date=None,
    include_monte_carlo=False,
    n_sims=10000,
):
    (
        optimal_lineups,
        team_schedules,
        players_dict,
        active_slots_set,
        scoreboard1,
        scoreboard2,
        accumulated_stats,
        player_games,
        inactive_players,
        live_progress_by_date,
        live_adjustment,
        date_start_str,
        matchup_period,
    ) = _fetch_live_matchup_context(
        yahoo_query,
        team1,
        team2,
        week_num,
        date_start,
        roster_positions,
        stats_source,
        nba_schedule,
        live_progress_by_date=live_progress_by_date,
    )

    win_probs, agg_dists = _compute_analytical_result(
        optimal_lineups,
        team_schedules,
        players_dict,
        active_slots_set,
        scoreboard1,
        scoreboard2,
        live_progress_by_date,
        date_start_str,
        stats_source,
    )

    result = {
        "win_probs": win_probs,
        "agg_dists": agg_dists,
        "analytical_projections": agg_dists,
        "optimal_lineups": optimal_lineups,
        "team_schedules": team_schedules,
        "inactive_players": inactive_players,
        "accumulated_stats": accumulated_stats,
        "player_games": player_games,
        "live_game_progress": live_progress_by_date,
        "live_adjustment": live_adjustment,
        "matchup_period": matchup_period,
    }

    if include_monte_carlo:
        mc_win_pcts, mc_sim_avg = _compute_monte_carlo_result(
            optimal_lineups,
            team_schedules,
            players_dict,
            active_slots_set,
            scoreboard1,
            scoreboard2,
            live_progress_by_date,
            date_start_str,
            stats_source,
            n_sims=n_sims,
        )
        result["monte_carlo"] = {
            "win_pcts": mc_win_pcts,
            "sim_avg": mc_sim_avg,
        }

    return result


def matchup_analysis_monte_carlo(
    yahoo_query,
    team1,
    team2,
    week_num,
    date_start,
    roster_positions,
    stats_source,
    nba_schedule,
    n_sims=10000,
    live_progress_by_date=None,
):
    (
        optimal_lineups,
        team_schedules,
        players_dict,
        active_slots_set,
        scoreboard1,
        scoreboard2,
        accumulated_stats,
        player_games,
        inactive_players,
        live_progress_by_date,
        live_adjustment,
        date_start_str,
        matchup_period,
    ) = _fetch_live_matchup_context(
        yahoo_query,
        team1,
        team2,
        week_num,
        date_start,
        roster_positions,
        stats_source,
        nba_schedule,
        live_progress_by_date=live_progress_by_date,
    )

    win_pcts, sim_avg = _compute_monte_carlo_result(
        optimal_lineups,
        team_schedules,
        players_dict,
        active_slots_set,
        scoreboard1,
        scoreboard2,
        live_progress_by_date,
        date_start_str,
        stats_source,
        n_sims=n_sims,
    )

    return {
        "win_pcts": win_pcts,
        "sim_avg": sim_avg,
        "inactive_players": inactive_players,
        "accumulated_stats": accumulated_stats,
        "player_games": player_games,
        "live_game_progress": live_progress_by_date,
        "live_adjustment": live_adjustment,
        "matchup_period": matchup_period,
    }
