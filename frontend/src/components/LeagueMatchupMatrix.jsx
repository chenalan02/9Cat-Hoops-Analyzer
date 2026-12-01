import { useState, useMemo } from 'react';
import { CATEGORIES } from '../utils/zScore.js';

function cellTierClass(winProb) {
  if (winProb >= 0.62) return 'hm-strong';
  if (winProb >= 0.53) return 'hm-good';
  if (winProb >= 0.47) return 'hm-even';
  if (winProb >= 0.38) return 'hm-poor';
  return 'hm-bad';
}

function chipTierClass(prob) {
  if (prob >= 0.6) return 'good';
  if (prob >= 0.4) return 'even';
  return 'bad';
}

function shortTeamLabel(name) {
  const s = String(name || '').trim();
  if (s.length <= 10) return s;
  return `${s.slice(0, 9)}…`;
}

export default function LeagueMatchupMatrix({ rankedTeams = [], matrix = {}, myTeamId = null }) {
  const [displayMode, setDisplayMode] = useState('cats');
  const [selectedPair, setSelectedPair] = useState(null);

  const teamById = useMemo(
    () => new Map(rankedTeams.map(r => [String(r.teamId), r])),
    [rankedTeams]
  );

  if (!rankedTeams.length) return null;

  const selectedRow = selectedPair ? teamById.get(String(selectedPair.rowId)) : null;
  const selectedCol = selectedPair ? teamById.get(String(selectedPair.colId)) : null;
  const selectedCell = selectedRow && selectedCol
    ? matrix?.[selectedRow.teamId]?.[selectedCol.teamId]
    : null;

  return (
    <div className="card league-matrix-card fade-up">
      <div className="matrix-header">
        <div className="matrix-title-group">
          <h3 className="matrix-title">⚔️ Head-to-Head Matchup Matrix</h3>
          <p className="matrix-subtitle">
            Row team&apos;s projected weekly result vs. each column opponent (ordered by Power Rank)
          </p>
        </div>

        <div className="matrix-mode-toggle" role="group" aria-label="Matchup matrix metric display">
          <button
            type="button"
            className={`matrix-mode-btn ${displayMode === 'cats' ? 'active' : ''}`}
            onClick={() => setDisplayMode('cats')}
          >
            Exp. Cats
          </button>
          <button
            type="button"
            className={`matrix-mode-btn ${displayMode === 'winpct' ? 'active' : ''}`}
            onClick={() => setDisplayMode('winpct')}
          >
            Win %
          </button>
        </div>
      </div>

      <div className="matrix-legend">
        <span className="matrix-legend-item"><span className="matrix-swatch hm-strong" /> Strong edge (&ge;62%)</span>
        <span className="matrix-legend-item"><span className="matrix-swatch hm-good" /> Slight edge</span>
        <span className="matrix-legend-item"><span className="matrix-swatch hm-even" /> Toss-up (47–53%)</span>
        <span className="matrix-legend-item"><span className="matrix-swatch hm-poor" /> Underdog</span>
        <span className="matrix-legend-item"><span className="matrix-swatch hm-bad" /> Tough (&lt;38%)</span>
        <span className="matrix-legend-hint">Click any matchup cell to inspect 9-cat win odds</span>
      </div>

      <div className="matrix-table-wrap">
        <table className="matrix-table" aria-label="Head-to-head matchup probability matrix">
          <thead>
            <tr>
              <th className="matrix-corner">Team</th>
              {rankedTeams.map(col => {
                const isMyCol = myTeamId != null && String(col.teamId) === String(myTeamId);
                return (
                  <th
                    key={col.teamId}
                    className={`matrix-col-hdr ${isMyCol ? 'is-my-col' : ''}`}
                    title={`#${col.overallRank} ${col.team.name}`}
                  >
                    <span className="matrix-col-rank">#{col.overallRank}</span>
                    <span className="matrix-col-name">{shortTeamLabel(col.team.name)}</span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rankedTeams.map(row => {
              const isMyRow = myTeamId != null && String(row.teamId) === String(myTeamId);
              return (
                <tr key={row.teamId} className={isMyRow ? 'is-my-row' : ''}>
                  <th
                    scope="row"
                    className={`matrix-row-hdr ${isMyRow ? 'is-my-row' : ''}`}
                    title={`#${row.overallRank} ${row.team.name}`}
                  >
                    <span className="matrix-row-rank">#{row.overallRank}</span>
                    <span className="matrix-row-name">{row.team.name}</span>
                    {isMyRow && <span className="badge badge-green matrix-you-badge">You</span>}
                  </th>
                  {rankedTeams.map(col => {
                    const isMyCol = myTeamId != null && String(col.teamId) === String(myTeamId);
                    if (String(row.teamId) === String(col.teamId)) {
                      return (
                        <td
                          key={col.teamId}
                          className={`matrix-diag ${isMyCol ? 'is-my-col' : ''}`}
                        >
                          —
                        </td>
                      );
                    }
                    const cell = matrix?.[row.teamId]?.[col.teamId];
                    if (!cell) {
                      return <td key={col.teamId} className="matrix-diag">—</td>;
                    }
                    const isSelected = Boolean(
                      selectedPair &&
                      String(selectedPair.rowId) === String(row.teamId) &&
                      String(selectedPair.colId) === String(col.teamId)
                    );
                    const winPct = Math.round(cell.matchupWinProb * 100);
                    const scoreStr = `${cell.expectedCats.toFixed(1)}–${cell.oppExpectedCats.toFixed(1)}`;
                    const tierCls = cellTierClass(cell.matchupWinProb);

                    return (
                      <td
                        key={col.teamId}
                        className={`matrix-cell-td ${isMyCol ? 'is-my-col' : ''}`}
                      >
                        <button
                          type="button"
                          className={`matrix-cell-btn ${tierCls} ${isSelected ? 'is-selected' : ''}`}
                          aria-pressed={isSelected}
                          title={`${row.team.name} vs. ${col.team.name}: ${cell.expectedCats.toFixed(2)}–${cell.oppExpectedCats.toFixed(2)} Exp. Cats (${winPct}% H2H Win)`}
                          onClick={() => setSelectedPair(prev => (
                            prev &&
                            String(prev.rowId) === String(row.teamId) &&
                            String(prev.colId) === String(col.teamId)
                              ? null
                              : { rowId: row.teamId, colId: col.teamId }
                          ))}
                        >
                          {displayMode === 'cats' ? scoreStr : `${winPct}%`}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {selectedRow && selectedCol && selectedCell && (
        <div className="matrix-breakdown" role="region" aria-label="Selected head-to-head breakdown">
          <div className="matrix-breakdown-hdr">
            <div className="matrix-breakdown-title">
              <strong>{selectedRow.team.name}</strong>
              <span className="matrix-vs-sep">vs.</span>
              <strong>{selectedCol.team.name}</strong>
              <span className="matrix-breakdown-pill">
                {selectedCell.expectedCats.toFixed(2)}–{selectedCell.oppExpectedCats.toFixed(2)} Exp. Cats
              </span>
              <span className={`matrix-breakdown-pill ${chipTierClass(selectedCell.matchupWinProb)}`}>
                {Math.round(selectedCell.matchupWinProb * 100)}% Matchup Win
              </span>
            </div>
            <button
              type="button"
              className="matrix-breakdown-close"
              onClick={() => setSelectedPair(null)}
              aria-label="Close matchup breakdown"
              title="Close breakdown"
            >
              ×
            </button>
          </div>
          <div className="matrix-breakdown-cats">
            {CATEGORIES.map(cat => {
              const p = selectedCell.perCat?.[cat.key] ?? 0.5;
              const pct = Math.round(p * 100);
              return (
                <span key={cat.key} className={`mb-chip ${chipTierClass(p)}`}>
                  <span className="mb-chip-cat">{cat.key}</span>
                  <span className="mb-chip-pct">{pct}%</span>
                </span>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
