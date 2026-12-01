import { useState, useMemo, useContext, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { TeamDataContext } from '../App.jsx';
import { CATEGORIES, zScoreClass, zScoreBgClass } from '../utils/zScore.js';
import { computeLeaguePowerRankings } from '../utils/tradeEngine.js';
import { formatMu, formatPct } from '../utils/formatters.js';
import LeagueMatchupMatrix from '../components/LeagueMatchupMatrix.jsx';
import LeagueWeeklyProjectionsChart from '../components/LeagueWeeklyProjectionsChart.jsx';
import YahooRefreshButton from '../components/common/YahooRefreshButton.jsx';
import { LoadingView, EmptyState } from '../components/common/PageStateGuard.jsx';
import SortIcon from '../components/common/SortIcon.jsx';
import './LeagueRankingsPage.css';

const SOURCE_OPTIONS = [
  { key: 'ros', label: 'ROS', desc: 'Rest of Season (ROS)' },
  { key: 'ema', label: 'EMA', desc: 'Recent Form (EMA)' },
];

const HEALTH_OPTIONS = [
  { key: 'full',    label: 'Full Strength',  desc: 'Activates IR players via H2H greedy drop (up to standard roster size)' },
  { key: 'current', label: 'Current Health', desc: 'Excludes IR slots and OUT/INJ players; backfills open eligible IL/IL+ slots with waiver-level replacements' },
];

function rankZ(rank, total) {
  if (!rank || !total || total <= 1) return 0;
  return ((total - rank) / (total - 1)) * 3 - 1.5;
}

function winProbToZ(prob) {
  if (prob === null || prob === undefined || Number.isNaN(prob)) return 0;
  return (prob - 0.5) * 4;
}

export default function LeagueRankingsPage() {
  const { leagueData, myTeam, loading, refreshTeam } = useContext(TeamDataContext);
  const navigate = useNavigate();
  const [statsSource, setStatsSource] = useState('ros');
  const [healthMode, setHealthMode] = useState('full');
  const [sortKey, setSortKey] = useState('overall');
  const [sortDir, setSortDir] = useState('asc');
  const [healthTip, setHealthTip] = useState(null);

  useEffect(() => {
    setHealthTip(null);
  }, [healthMode, statsSource]);

  useEffect(() => {
    if (!healthTip) return undefined;
    const close = () => setHealthTip(null);
    const onKeyDown = (e) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKeyDown);
    if (healthTip.pinned) {
      document.addEventListener('click', close);
    }
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKeyDown);
      if (healthTip.pinned) {
        document.removeEventListener('click', close);
      }
    };
  }, [healthTip]);

  const buildHealthTip = (el, payload, pinned = false) => {
    const r = el.getBoundingClientRect();
    return {
      ...payload,
      rect: {
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        width: r.width,
      },
      pinned,
    };
  };

  const pillHandlers = (payload) => ({
    onMouseEnter: (e) => {
      const target = e.currentTarget;
      setHealthTip(prev => (prev?.pinned ? prev : buildHealthTip(target, payload, false)));
    },
    onMouseLeave: () => {
      setHealthTip(prev => (prev && !prev.pinned && prev.key === payload.key ? null : prev));
    },
    onFocus: (e) => {
      const target = e.currentTarget;
      setHealthTip(prev => (prev?.pinned ? prev : buildHealthTip(target, payload, false)));
    },
    onBlur: () => {
      setHealthTip(prev => (prev && !prev.pinned && prev.key === payload.key ? null : prev));
    },
    onClick: (e) => {
      e.stopPropagation();
      const target = e.currentTarget;
      setHealthTip(prev => (
        prev?.key === payload.key && prev.pinned
          ? null
          : buildHealthTip(target, payload, true)
      ));
    },
  });

  const powerData = useMemo(() => {
    if (!leagueData?.teams?.length) {
      return { teams: [], matrix: {}, games: 3.5, healthMode, standardCap: 13, effectiveTeams: [] };
    }
    return computeLeaguePowerRankings(leagueData.teams, statsSource, {
      healthMode,
      rosterPositions: leagueData.roster_positions,
    });
  }, [leagueData, statsSource, healthMode]);

  const sorted = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...powerData.teams].sort((a, b) => {
      if (sortKey === 'overall') {
        return dir * (a.overallRank - b.overallRank);
      }
      if (sortKey === 'expCats') {
        return dir * (a.expectedCatWins - b.expectedCatWins)
          || dir * (a.matchupWinPct - b.matchupWinPct);
      }
      if (sortKey === 'h2hWin') {
        return dir * (a.matchupWinPct - b.matchupWinPct)
          || dir * (a.expectedCatWins - b.expectedCatWins);
      }
      const rankDiff = (a.catRanks[sortKey] ?? 999) - (b.catRanks[sortKey] ?? 999);
      if (rankDiff !== 0) return dir * rankDiff;
      return dir * ((b.perCatWinProb[sortKey] ?? 0.5) - (a.perCatWinProb[sortKey] ?? 0.5));
    });
  }, [powerData.teams, sortKey, sortDir]);

  const handleSort = (key) => {
    if (sortKey === key) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'expCats' || key === 'h2hWin' ? 'desc' : 'asc');
    }
  };

  if (loading) {
    return <LoadingView message="Loading your team…" />;
  }

  if (!leagueData) {
    return (
      <EmptyState
        icon="🏆"
        title="No League Data"
        description="Analyze your team first to unlock league power rankings."
        actionLabel="Analyze My Team"
        onAction={() => navigate('/')}
      />
    );
  }

  const totalTeams = sorted.length;
  const sourceMeta = SOURCE_OPTIONS.find(s => s.key === statsSource) || SOURCE_OPTIONS[0];

  return (
    <div className="league-page page-wrapper fade-up">
      <div className="section">
        <div className="page-header">
          <div>
            <h1 className="section-title" style={{ textAlign: 'left' }}>🏆 League Power Rankings</h1>
            <p className="section-subtitle" style={{ textAlign: 'left' }}>
              {leagueData.name} — {leagueData.season} Season &middot; {sourceMeta.desc}
            </p>
          </div>
          <div className="league-header-controls">
            <div className="league-source-group">
              <span className="league-source-label">Roster:</span>
              <div className="league-source-toggle" role="group" aria-label="Roster health mode">
                {HEALTH_OPTIONS.map(opt => (
                  <button
                    key={opt.key}
                    type="button"
                    className={`league-source-btn ${healthMode === opt.key ? 'active' : ''}`}
                    onClick={() => setHealthMode(opt.key)}
                    title={opt.desc}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="league-source-group">
              <span className="league-source-label">Projection:</span>
              <div className="league-source-toggle" role="group" aria-label="Projection source">
                {SOURCE_OPTIONS.map(opt => (
                  <button
                    key={opt.key}
                    type="button"
                    className={`league-source-btn ${statsSource === opt.key ? 'active' : ''}`}
                    onClick={() => setStatsSource(opt.key)}
                    title={opt.desc}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <YahooRefreshButton
              loading={loading}
              onRefresh={refreshTeam}
              title="Reload latest team and league data from Yahoo Fantasy"
            />
          </div>
        </div>

        <p className="table-hint">
          All-play Head-to-Head rankings from volume-weighted weekly distributions ({powerData.games} gm/wk).
          {' '}
          {healthMode === 'full'
            ? `Full Strength activates IR players via H2H greedy drop (up to ${powerData.standardCap} active/bench spots).`
            : 'Current Health excludes IR slots and OUT/INJ players, backfilling open eligible IL/IL+ slots with waiver-level replacements.'}
          {' '}
          <strong>Exp. Cats</strong> = avg expected categories won vs. every opponent (rewarding strong punt builds);{' '}
          <strong>H2H Win %</strong> = avg chance of winning &ge;5 of 9 categories. Click any header to sort.
        </p>

        <div className="data-table-wrapper">
          <table className="data-table league-table" aria-label="League team rankings">
            <thead>
              <tr>
                <th
                  style={{ textAlign: 'left' }}
                  className={sortKey === 'overall' ? 'sort-active' : ''}
                  onClick={() => handleSort('overall')}
                >
                  Team <SortIcon active={sortKey === 'overall'} dir={sortDir} />
                </th>
                <th
                  className={sortKey === 'overall' ? 'sort-active' : ''}
                  onClick={() => handleSort('overall')}
                  style={{ textAlign: 'center' }}
                  title="Overall all-play rank by Expected Categories Won / Week"
                >
                  Rank <SortIcon active={sortKey === 'overall'} dir={sortDir} />
                </th>
                <th
                  className={sortKey === 'expCats' ? 'sort-active' : ''}
                  onClick={() => handleSort('expCats')}
                  style={{ textAlign: 'right' }}
                  title="Average expected category wins per week against all opponents (out of 9)"
                >
                  Exp. Cats <SortIcon active={sortKey === 'expCats'} dir={sortDir} />
                </th>
                <th
                  className={sortKey === 'h2hWin' ? 'sort-active' : ''}
                  onClick={() => handleSort('h2hWin')}
                  style={{ textAlign: 'center' }}
                  title="Average P(win >= 5 of 9 categories) against every opponent in the league"
                >
                  H2H Win % <SortIcon active={sortKey === 'h2hWin'} dir={sortDir} />
                </th>
                {CATEGORIES.map(cat => (
                  <th
                    key={cat.key}
                    className={sortKey === cat.key ? 'sort-active' : ''}
                    onClick={() => handleSort(cat.key)}
                    style={{ textAlign: 'center' }}
                  >
                    {cat.key} <SortIcon active={sortKey === cat.key} dir={sortDir} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map(({
                team,
                overallRank,
                expectedCatWins,
                matchupWinPct,
                favoredCount,
                unfavoredCount,
                evenCount,
                perCatWinProb,
                catRanks,
                dist,
                irChanges,
                outExcluded,
                waiverBackfills,
              }) => {
                const isMyTeam = team.team_id === myTeam?.team_id;
                const expBarPct = Math.min(100, Math.max(0, (expectedCatWins / CATEGORIES.length) * 100));
                const expZ = winProbToZ(expectedCatWins / CATEGORIES.length);
                const h2hZ = winProbToZ(matchupWinPct);
                const recordLabel = evenCount > 0
                  ? `${favoredCount}–${unfavoredCount}–${evenCount}`
                  : `${favoredCount}–${unfavoredCount}`;
                const irActivatedCount = irChanges?.activated?.length || 0;
                const outExcludedCount = outExcluded?.length || 0;
                const backfillCount = waiverBackfills?.length || 0;
                const irTooltip = irActivatedCount > 0
                  ? `Full Strength: Activated ${irChanges.activated.map(p => p.name).join(', ')} · ${
                      irChanges.dropped?.length
                        ? `Dropped ${irChanges.dropped.map(p => p.name).join(', ')}`
                        : 'Open spot (no drop)'
                    }`
                  : '';
                const outTooltip = outExcludedCount > 0
                  ? `Excluded (OUT/INJ): ${outExcluded.map(p => `${p.name}${p.status ? ` (${p.status})` : ''}`).join(', ')}${
                      backfillCount > 0
                        ? ` · +${backfillCount} waiver replacement${backfillCount > 1 ? 's' : ''} via open IR`
                        : ''
                    }`
                  : '';

                const irKey = `${team.team_id}:ir`;
                const outKey = `${team.team_id}:out`;

                return (
                  <tr key={team.team_id} className={isMyTeam ? 'my-team-row' : ''}>
                    <td>
                      <div className="league-team-cell">
                        <span className="league-team-name">{team.name}</span>
                        {isMyTeam && <span className="badge badge-green" style={{ fontSize: '0.65rem' }}>You</span>}
                        {healthMode === 'full' && irActivatedCount > 0 && (
                          <button
                            type="button"
                            className={`league-health-pill ir ${healthTip?.key === irKey ? 'active' : ''}`}
                            aria-label={irTooltip}
                            aria-expanded={healthTip?.key === irKey}
                            {...pillHandlers({
                              key: irKey,
                              kind: 'ir',
                              teamName: team.name,
                              irChanges,
                              outExcluded,
                            })}
                          >
                            🏥 +{irActivatedCount} IR
                          </button>
                        )}
                        {healthMode === 'current' && outExcludedCount > 0 && (
                          <button
                            type="button"
                            className={`league-health-pill out ${healthTip?.key === outKey ? 'active' : ''}`}
                            aria-label={outTooltip}
                            aria-expanded={healthTip?.key === outKey}
                            {...pillHandlers({
                              key: outKey,
                              kind: 'out',
                              teamName: team.name,
                              irChanges,
                              outExcluded,
                              waiverBackfills,
                            })}
                          >
                            🩹 −{outExcludedCount} OUT{backfillCount > 0 ? ` · +${backfillCount} WVR` : ''}
                          </button>
                        )}
                      </div>
                    </td>
                    <td style={{ textAlign: 'center', fontWeight: 800 }}>
                      <span className={zScoreClass(rankZ(overallRank, totalTeams))}>
                        #{overallRank}
                      </span>
                    </td>
                    <td>
                      <div
                        className="league-exp-cell"
                        title={`${expectedCatWins.toFixed(2)} expected category wins per week vs. league avg`}
                      >
                        <div className="league-exp-num-row">
                          <strong className={zScoreClass(expZ)}>{expectedCatWins.toFixed(2)}</strong>
                          <span className="league-exp-denom">/9</span>
                        </div>
                        <div className="league-exp-bar" aria-hidden="true">
                          <div
                            className={`league-exp-fill ${zScoreBgClass(expZ)} ${zScoreClass(expZ)}`}
                            style={{ width: `${expBarPct}%` }}
                          />
                        </div>
                      </div>
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <div
                        className="league-h2h-cell"
                        title={`Avg P(win >= 5 of 9 cats) vs every opponent · Favored against ${favoredCount} of ${Math.max(0, totalTeams - 1)} teams (${recordLabel})`}
                      >
                        <strong className={zScoreClass(h2hZ)}>{formatPct(matchupWinPct)}</strong>
                        <span className="league-h2h-rec">{recordLabel}</span>
                      </div>
                    </td>
                    {CATEGORIES.map(cat => {
                      const rank = catRanks[cat.key];
                      const winProb = perCatWinProb[cat.key] ?? 0.5;
                      const tierZ = winProbToZ(winProb);
                      const isRate = cat.derived === 'fg' || cat.derived === 'ft';
                      const muVal = dist?.[cat.key]?.mu;
                      const muDisplay = muVal != null
                        ? `${formatMu(muVal, cat.key)}${isRate ? '' : '/wk'}`
                        : '—';
                      return (
                        <td
                          key={cat.key}
                          className={`league-cat-td ${zScoreBgClass(tierZ)}`}
                          title={`${cat.label}: ${muDisplay} · #${rank} of ${totalTeams} · ${formatPct(winProb)} avg H2H win chance`}
                        >
                          <div className="league-cat-cell">
                            <span className={`league-cat-rank ${zScoreClass(tierZ)}`}>#{rank}</span>
                            <span className="league-cat-pct">{Math.round(winProb * 100)}%</span>
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <p className="table-legend">
          <span><span className="z-elite">■</span> Strong (&ge;62.5% H2H)</span>
          <span><span className="z-avg">■</span> Toss-up (37.5–62.5%)</span>
          <span><span className="z-bad">■</span> Weak (&lt;37.5% H2H)</span>
        </p>

        <LeagueMatchupMatrix
          rankedTeams={powerData.teams}
          matrix={powerData.matrix}
          myTeamId={myTeam?.team_id}
        />

        <LeagueWeeklyProjectionsChart
          leagueTeams={powerData.effectiveTeams}
          myTeam={myTeam}
          statsSource={statsSource}
        />
      </div>
      {typeof document !== 'undefined' && document.body && healthTip && createPortal(
        (() => {
          const placement = healthTip.rect.top > 150 ? 'top' : 'bottom';
          const maxW = 300;
          const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
          const left = Math.max(12, Math.min(healthTip.rect.left, vw - maxW - 12));
          const style = {
            left: `${left}px`,
            top: placement === 'top' ? `${healthTip.rect.top - 8}px` : `${healthTip.rect.bottom + 8}px`,
            transform: placement === 'top' ? 'translateY(-100%)' : 'none',
          };
          return (
            <div
              className={`league-health-popover ${healthTip.kind}${healthTip.pinned ? ' pinned' : ''}`}
              role="tooltip"
              style={style}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="league-health-popover-head">
                <span className="league-health-popover-team">{healthTip.teamName}</span>
                <span className={`league-health-popover-kind ${healthTip.kind}`}>
                  {healthTip.kind === 'ir' ? 'Full Strength IR Swaps' : 'Excluded (OUT / INJ)'}
                </span>
              </div>
              {healthTip.kind === 'ir' ? (
                <>
                  <div className="league-health-popover-section">
                    <div className="league-health-popover-label">Activated from IR</div>
                    <ul className="league-health-popover-list">
                      {(healthTip.irChanges?.activated || []).map((p, idx) => (
                        <li key={p.player_id || `${p.name}-${idx}`} className="league-health-popover-row">
                          <span>{p.name}</span>
                          {p.pos && <span className="league-health-popover-status ir">{p.pos}</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="league-health-popover-section">
                    <div className="league-health-popover-label">Dropped (Greedy H2H)</div>
                    {healthTip.irChanges?.dropped?.length ? (
                      <ul className="league-health-popover-list">
                        {healthTip.irChanges.dropped.map((p, idx) => (
                          <li key={p.player_id || `${p.name}-${idx}`} className="league-health-popover-row">
                            <span>{p.name}</span>
                            {p.pos && <span className="league-health-popover-status muted">{p.pos}</span>}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <div className="league-health-popover-empty">Open roster spot (no drop needed)</div>
                    )}
                  </div>
                </>
              ) : (
                <div className="league-health-popover-section">
                  <ul className="league-health-popover-list">
                    {(healthTip.outExcluded || []).map((p, idx) => {
                      const match = (healthTip.waiverBackfills || []).find(
                        b => (b.player?.player_id && p.player_id && b.player.player_id === p.player_id)
                          || b.player?.name === p.name
                      );
                      const st = String(p.status || '').toUpperCase().trim();
                      const shortHandReason = st === 'SUSP'
                        ? 'Not IR-eligible (short-handed)'
                        : (st === 'INJ' || st === 'INJ_OUT'
                          ? 'No open IL/IL+ slot (short-handed)'
                          : 'No open IL+ slot (short-handed)');
                      return (
                        <li key={p.player_id || `${p.name}-${idx}`} className="league-health-popover-item">
                          <div className="league-health-popover-row">
                            <span>{p.name}</span>
                            <span className="league-health-popover-status out">{p.status || 'OUT'}</span>
                          </div>
                          {match ? (
                            <div className="league-health-popover-sub backfilled">
                              ↳ Stashed to open {match.slot} → +1 {match.replacementName}
                            </div>
                          ) : (
                            <div className="league-health-popover-sub">
                              ↳ {shortHandReason}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          );
        })(),
        document.body
      )}
    </div>
  );
}
