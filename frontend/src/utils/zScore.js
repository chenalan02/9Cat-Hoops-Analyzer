export const CATEGORIES = [
  { key: 'FG%',  label: 'Field Goal %',     muKey: null,      varKey: null,       icon: '', lowerBetter: false, derived: 'fg' },
  { key: 'FT%',  label: 'Free Throw %',     muKey: null,      varKey: null,       icon: '', lowerBetter: false, derived: 'ft' },
  { key: '3PM',  label: '3-Pointers Made',  muKey: 'mu_fg3m', varKey: 'var_fg3m', icon: '', lowerBetter: false },
  { key: 'PTS',  label: 'Points',           muKey: 'mu_pts',  varKey: 'var_pts',  icon: '', lowerBetter: false },
  { key: 'REB',  label: 'Rebounds',         muKey: 'mu_reb',  varKey: 'var_reb',  icon: '', lowerBetter: false },
  { key: 'AST',  label: 'Assists',          muKey: 'mu_ast',  varKey: 'var_ast',  icon: '', lowerBetter: false },
  { key: 'STL',  label: 'Steals',           muKey: 'mu_stl',  varKey: 'var_stl',  icon: '', lowerBetter: false },
  { key: 'BLK',  label: 'Blocks',           muKey: 'mu_blk',  varKey: 'var_blk',  icon: '', lowerBetter: false },
  { key: 'TO',   label: 'Turnovers',        muKey: 'mu_tov',  varKey: 'var_tov',  icon: '', lowerBetter: true },
];

export function getPlayerStatsObject(player, statsSource = 'ema') {
  if (!player) return null;
  const hasStats = (s) => s && Object.keys(s).length > 0 && (s.mu_pts !== undefined || s.z_total !== undefined);
  if (statsSource === 'preseason') {
    if (hasStats(player.preseason_stats)) return player.preseason_stats;
    if (hasStats(player.ros_stats)) return player.ros_stats;
  } else if (statsSource === 'weekly') {
    if (hasStats(player.weekly_stats)) return player.weekly_stats;
  } else if (statsSource === 'ros') {
    if (hasStats(player.ros_stats)) return player.ros_stats;
  }
  if (hasStats(player.ema_stats)) return player.ema_stats;
  if (hasStats(player.ros_stats)) return player.ros_stats;
  if (hasStats(player.preseason_stats)) return player.preseason_stats;
  return player.ema_stats || null;
}

export function getPlayerMu(player, cat, statsSource = 'ema') {
  const s = getPlayerStatsObject(player, statsSource);
  if (!s) return null;
  if (cat.derived === 'fg') {
    return s.mu_fga > 0 ? s.mu_fgm / s.mu_fga : null;
  }
  if (cat.derived === 'ft') {
    return s.mu_fta > 0 ? s.mu_ftm / s.mu_fta : null;
  }
  return s[cat.muKey] ?? null;
}

function nonneg(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function playerRatioMoments(muM, varM, muA, varA) {
  const mm = nonneg(muM);
  const vm = nonneg(varM);
  const ma = nonneg(muA);
  const va = nonneg(varA);
  if (ma <= 0) return { effVarM: 0, varA: 0, covMA: 0 };
  const p = Math.min(Math.max(mm / ma, 0), 1);
  const binomFloor = p * p * va + ma * p * (1 - p);
  const effVarM = Math.max(vm, binomFloor);
  const covMA = p * va;
  return { effVarM, varA: va, covMA };
}

export function ratioVariance(muM, effVarM, muA, varA, covMA) {
  const mm = nonneg(muM);
  const vm = nonneg(effVarM);
  const ma = nonneg(muA);
  const va = nonneg(varA);
  const cov = nonneg(covMA);
  if (ma <= 0) return 0;
  const pBar = mm / ma;
  const numerator = vm + pBar * pBar * va - 2 * pBar * cov;
  return Math.max(numerator / (ma * ma), 0);
}

// Delta-method variance approximation for ratio stats incorporating conditional-Binomial Cov(M, A)
export function getPlayerVar(player, cat, statsSource = 'ema') {
  const s = getPlayerStatsObject(player, statsSource);
  if (!s) return null;
  if (cat.derived === 'fg' || cat.derived === 'ft') {
    const mKey = cat.derived === 'fg' ? 'fgm' : 'ftm';
    const aKey = cat.derived === 'fg' ? 'fga' : 'fta';
    const ma = Number(s[`mu_${aKey}`]);
    if (!ma || ma <= 0) return null;
    const mm = Number(s[`mu_${mKey}`] ?? 0);
    const { effVarM, varA, covMA } = playerRatioMoments(mm, s[`var_${mKey}`], ma, s[`var_${aKey}`]);
    return ratioVariance(mm, effVarM, ma, varA, covMA);
  }
  return s[cat.varKey] ?? null;
}

export function buildLeagueMuMap(allPlayers, statsSource = 'ema') {
  const map = {};
  for (const cat of CATEGORIES) {
    const vals = allPlayers
      .map(p => getPlayerMu(p, cat, statsSource))
      .filter(v => v !== null && !isNaN(v));
    map[cat.key] = vals;
  }
  return map;
}

function mean(arr) {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function std(arr) {
  if (arr.length < 2) return 1;
  const m = mean(arr);
  const variance = arr.reduce((a, b) => a + (b - m) ** 2, 0) / (arr.length - 1);
  return Math.sqrt(variance) || 1;
}

export const DB_Z_KEYS = {
  PTS: 'z_pts',
  REB: 'z_reb',
  AST: 'z_ast',
  STL: 'z_stl',
  BLK: 'z_blk',
  '3PM': 'z_fg3m',
  'FG%': 'z_fg%',
  'FT%': 'z_ft%',
  TO: 'z_tov',
};

export function getPlayerZScore(player, cat, statsSource = 'ema', fallbackMean = 0, fallbackStd = 1) {
  const s = getPlayerStatsObject(player, statsSource);
  if (!s) return null;
  const dbKey = DB_Z_KEYS[cat.key];
  const dbZ = s[dbKey];
  if (dbZ !== undefined && dbZ !== null && !isNaN(dbZ)) {
    return Number(dbZ);
  }
  const mu = getPlayerMu(player, cat, statsSource);
  if (mu === null) return null;
  let z = (mu - fallbackMean) / (fallbackStd || 1);
  if (cat.lowerBetter) z = -z;
  return z;
}

export function getPlayerTotalZ(player, statsSource = 'ema') {
  const s = getPlayerStatsObject(player, statsSource);
  const rawZ = s?.z_total;
  if (rawZ != null && !isNaN(rawZ)) return Number(rawZ);
  return player?.z_total ?? player?.ema_stats?.z_total ?? 0;
}

export function computeLeagueZScores(allTeams, activeCats = CATEGORIES.map(c => c.key), statsSource = 'ema') {
  const allPlayers = allTeams.flatMap(t => t.players);
  const leagueMuMap = buildLeagueMuMap(allPlayers, statsSource);

  const stats = {};
  for (const cat of CATEGORIES) {
    stats[cat.key] = {
      mean: mean(leagueMuMap[cat.key]),
      std: std(leagueMuMap[cat.key]),
    };
  }

  for (const team of allTeams) {
    for (const player of team.players) {
      const s = getPlayerStatsObject(player, statsSource);
      player.zScores = {};
      let zSum = 0;
      for (const cat of CATEGORIES) {
        const dbKey = DB_Z_KEYS[cat.key];
        const dbZ = s?.[dbKey] ?? player[dbKey];
        if (dbZ !== undefined && dbZ !== null && !isNaN(dbZ)) {
          player.zScores[cat.key] = Number(dbZ);
          if (activeCats.includes(cat.key)) zSum += Number(dbZ);
        } else {
          const mu = getPlayerMu(player, cat, statsSource);
          if (mu === null) { player.zScores[cat.key] = null; continue; }
          let z = (mu - stats[cat.key].mean) / stats[cat.key].std;
          if (cat.lowerBetter) z = -z;
          player.zScores[cat.key] = z;
          if (activeCats.includes(cat.key)) zSum += z;
        }
      }

      const rawZTotal = s?.z_total ?? player.z_total;
      if (activeCats.length === CATEGORIES.length && rawZTotal != null && !isNaN(rawZTotal)) {
        player.z_total = Number(rawZTotal);
        player.zSum = Number(rawZTotal);
      } else {
        player.zSum = zSum;
        if (player.z_total == null) {
          player.z_total = zSum;
        }
      }
    }
  }

  return allTeams;
}

export function rankPlayers(players) {
  const irSet = new Set(['IL', 'IL+', 'IR', 'IR+', 'NA']);
  const sorted = [...players]
    .filter(p => !irSet.has(String(p.selected_position || '').toUpperCase().trim()))
    .sort((a, b) => ((b.z_total ?? b.zSum) ?? -999) - ((a.z_total ?? a.zSum) ?? -999));

  return sorted.map((p, i) => ({ ...p, rank: i + 1 }));
}

// Defaults to 3.5 games per week when schedule counts are omitted
export function computeTeamWeeklyProjection(players, projGames = 3.5, statsSource = 'ema') {
  const result = {};
  const irSet = new Set(['IL', 'IL+', 'IR', 'IR+', 'NA']);
  const activePlayers = (players || []).filter(
    p => !irSet.has(String(p?.selected_position || '').toUpperCase().trim())
  );

  let totalFGM = 0, totalFGA = 0, totalFTM = 0, totalFTA = 0;
  let totalFGMVar = 0, totalFGAVar = 0, totalFGCov = 0;
  let totalFTMVar = 0, totalFTAVar = 0, totalFTCov = 0;

  for (const player of activePlayers) {
    const s = getPlayerStatsObject(player, statsSource);
    if (!s) continue;
    const gp = s.mu_min > 0 ? projGames : 0;
    if (gp > 0) {
      const fgM = playerRatioMoments(s.mu_fgm, s.var_fgm, s.mu_fga, s.var_fga);
      const ftM = playerRatioMoments(s.mu_ftm, s.var_ftm, s.mu_fta, s.var_fta);
      totalFGM += (s.mu_fgm ?? 0) * gp;
      totalFGA += (s.mu_fga ?? 0) * gp;
      totalFTM += (s.mu_ftm ?? 0) * gp;
      totalFTA += (s.mu_fta ?? 0) * gp;
      totalFGMVar += fgM.effVarM * gp;
      totalFGAVar += fgM.varA * gp;
      totalFGCov += fgM.covMA * gp;
      totalFTMVar += ftM.effVarM * gp;
      totalFTAVar += ftM.varA * gp;
      totalFTCov += ftM.covMA * gp;
    }
  }

  for (const cat of CATEGORIES) {
    let teamMu = 0;
    let teamVar = 0;

    if (cat.derived === 'fg') {
      teamMu = totalFGA > 0 ? totalFGM / totalFGA : 0;
      teamVar = totalFGA > 0
        ? ratioVariance(totalFGM, totalFGMVar, totalFGA, totalFGAVar, totalFGCov)
        : 0;
    } else if (cat.derived === 'ft') {
      teamMu = totalFTA > 0 ? totalFTM / totalFTA : 0;
      teamVar = totalFTA > 0
        ? ratioVariance(totalFTM, totalFTMVar, totalFTA, totalFTAVar, totalFTCov)
        : 0;
    } else {
      for (const player of activePlayers) {
        const mu = getPlayerMu(player, cat, statsSource);
        const variance = getPlayerVar(player, cat, statsSource);
        if (mu === null) continue;
        const s = getPlayerStatsObject(player, statsSource);
        const gp = s?.mu_min > 0 ? projGames : 0;
        teamMu += mu * gp;
        if (variance !== null) teamVar += variance * gp;
      }
    }

    const sigma = Math.sqrt(Math.max(teamVar, 0));
    result[cat.key] = {
      mu: teamMu,
      ci95Low:  teamMu - 1.96 * sigma,
      ci95High: teamMu + 1.96 * sigma,
      ci68Low:  teamMu - sigma,
      ci68High: teamMu + sigma,
      ...(cat.derived === 'fg' ? { totalMakes: totalFGM, totalAttempts: totalFGA } : {}),
      ...(cat.derived === 'ft' ? { totalMakes: totalFTM, totalAttempts: totalFTA } : {}),
    };
  }

  return result;
}

export function zScoreClass(z) {
  if (z === null || isNaN(z)) return 'z-avg';
  if (z >  1.5) return 'z-elite';
  if (z >  0.5) return 'z-good';
  if (z > -0.5) return 'z-avg';
  if (z > -1.5) return 'z-poor';
  return 'z-bad';
}

export function zScoreBgClass(z) {
  if (z === null || isNaN(z)) return 'z-bg-avg';
  if (z >  1.5) return 'z-bg-elite';
  if (z >  0.5) return 'z-bg-good';
  if (z > -0.5) return 'z-bg-avg';
  if (z > -1.5) return 'z-bg-poor';
  return 'z-bg-bad';
}
