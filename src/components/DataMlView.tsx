import { TrendingUp, Upload } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { authFetch, readApiJson } from '../lib/firebase';
import type { DatasetItem, ForecastResult } from '../types/agentsphere';

function ForecastSvgChart({ forecast }: { forecast: ForecastResult }) {
  const pts = forecast.points;
  if (pts.length === 0) return null;

  const width = 680;
  const height = 240;
  const pad = { top: 20, right: 24, bottom: 32, left: 64 };

  const allValues: number[] = [];
  for (const p of pts) {
    if (p.actual !== null) allValues.push(p.actual);
    if (p.fitted !== null) allValues.push(p.fitted);
    if (p.forecast !== null) allValues.push(p.forecast);
    if (p.lowerBound !== null) allValues.push(p.lowerBound);
    if (p.upperBound !== null) allValues.push(p.upperBound);
  }
  const minVal = Math.min(...allValues) * 0.94;
  const maxVal = Math.max(...allValues) * 1.04;
  const range = maxVal - minVal || 1;

  const xPos = (idx: number) =>
    pad.left + (idx / Math.max(1, pts.length - 1)) * (width - pad.left - pad.right);
  const yPos = (val: number) =>
    height - pad.bottom - ((val - minVal) / range) * (height - pad.top - pad.bottom);

  const actualPath = pts
    .map((p, i) => (p.actual !== null ? `${i === 0 ? 'M' : 'L'} ${xPos(i)} ${yPos(p.actual)}` : ''))
    .filter(Boolean)
    .join(' ');

  const fittedPath = pts
    .map((p, i) => (p.fitted !== null ? `${i === 0 ? 'M' : 'L'} ${xPos(i)} ${yPos(p.fitted)}` : ''))
    .filter(Boolean)
    .join(' ');

  const forecastEntries = pts
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.forecast !== null);

  const lastActualIdx = pts.reduce(
    (acc, p, idx) => (p.actual !== null ? idx : acc),
    -1,
  );
  const forecastPath =
    forecastEntries.length > 0
      ? [
          lastActualIdx >= 0
            ? `M ${xPos(lastActualIdx)} ${yPos(pts[lastActualIdx].actual!)}`
            : '',
          ...forecastEntries.map(
            ({ p, i }, idx) =>
              `${lastActualIdx < 0 && idx === 0 ? 'M' : 'L'} ${xPos(i)} ${yPos(p.forecast!)}`,
          ),
        ]
          .filter(Boolean)
          .join(' ')
      : '';

  const bandPolygon =
    forecastEntries.length > 0
      ? [
          ...forecastEntries.map(({ p, i }) => `${xPos(i)},${yPos(p.upperBound!)}`),
          ...[...forecastEntries]
            .reverse()
            .map(({ p, i }) => `${xPos(i)},${yPos(p.lowerBound!)}`),
        ].join(' ')
      : '';

  const formatNum = (n: number) =>
    Math.abs(n) >= 1000000
      ? `${(n / 1000000).toFixed(2)}M`
      : Math.abs(n) >= 1000
        ? `${(n / 1000).toFixed(1)}k`
        : n.toFixed(1);

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto min-w-[500px]"
        role="img"
        aria-label={`Forecast chart for ${forecast.targetColumn}`}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const val = minVal + t * range;
          const y = yPos(val);
          return (
            <g key={t}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y}
                y2={y}
                stroke="currentColor"
                className="text-slate-200 dark:text-slate-800"
                strokeWidth="1"
              />
              <text
                x={pad.left - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono"
              >
                {formatNum(val)}
              </text>
            </g>
          );
        })}

        {bandPolygon && (
          <polygon
            points={bandPolygon}
            className="fill-blue-500/15 dark:fill-blue-400/15"
          />
        )}

        {fittedPath && (
          <path
            d={fittedPath}
            fill="none"
            stroke="#94A3B8"
            strokeWidth="1.5"
            strokeDasharray="4 4"
          />
        )}

        {actualPath && (
          <path d={actualPath} fill="none" stroke="#0F172A" className="dark:stroke-slate-100" strokeWidth="2.2" />
        )}

        {forecastPath && (
          <path
            d={forecastPath}
            fill="none"
            stroke="#1D4ED8"
            strokeWidth="2.2"
            strokeDasharray="6 3"
          />
        )}

        {pts.map((p, i) => {
          const val = p.actual ?? p.forecast;
          if (val === null) return null;
          return (
            <g key={p.step}>
              <circle
                cx={xPos(i)}
                cy={yPos(val)}
                r="3.2"
                className={
                  p.actual !== null
                    ? 'fill-slate-900 dark:fill-white'
                    : 'fill-blue-700 dark:fill-blue-400'
                }
              />
              {(pts.length <= 14 || i % 2 === 0) && (
                <text
                  x={xPos(i)}
                  y={height - 10}
                  textAnchor="middle"
                  className="fill-slate-400 text-[10px] font-mono"
                >
                  {p.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function DataMlView({
  workspaceId,
  datasets,
  onRefreshWorkspace,
}: {
  workspaceId: number;
  datasets: DatasetItem[];
  onRefreshWorkspace: () => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState<number | null>(
    datasets[0]?.id ?? null,
  );
  const [uploading, setUploading] = useState(false);
  const [targetCol, setTargetCol] = useState('');
  const [horizon, setHorizon] = useState(4);
  const [training, setTraining] = useState(false);
  const [forecast, setForecast] = useState<ForecastResult | null>(null);
  const [narrative, setNarrative] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeDataset =
    datasets.find((d) => d.id === selectedId) ?? datasets[0] ?? null;

  const numericColumns =
    activeDataset?.profile.columns.filter((c) => c.type === 'numeric') ?? [];
  const labelColumn = activeDataset?.profile.columns.find(
    (c) => c.type === 'date' || c.type === 'categorical',
  )?.name;

  useEffect(() => {
    if (activeDataset && (!targetCol || !numericColumns.some((c) => c.name === targetCol))) {
      setTargetCol(numericColumns[0]?.name ?? '');
    }
  }, [activeDataset, numericColumns, targetCol]);

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const csvText = await file.text();
      const res = await authFetch(`/api/workspaces/${workspaceId}/datasets`, {
        method: 'POST',
        body: JSON.stringify({ name: file.name, csvText }),
      });
      const data = await readApiJson(res);
      await onRefreshWorkspace();
      setSelectedId(data.dataset.id);
      setForecast(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to parse CSV.');
    } finally {
      setUploading(false);
    }
  };

  const handleRunForecast = async () => {
    if (!activeDataset || !targetCol) return;
    setTraining(true);
    setError(null);
    try {
      const res = await authFetch(`/api/datasets/${activeDataset.id}/forecast`, {
        method: 'POST',
        body: JSON.stringify({
          targetColumn: targetCol,
          labelColumn,
          horizon,
        }),
      });
      const data = await readApiJson(res);
      setForecast(data.forecast);
      setNarrative(data.narrative);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Forecast failed.');
    } finally {
      setTraining(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Dataset selector & upload bar */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
            Active Dataset
          </label>
          <select
            value={activeDataset?.id ?? ''}
            onChange={(e) => {
              setSelectedId(Number(e.target.value));
              setForecast(null);
              setNarrative(null);
            }}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
          >
            {datasets.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.rowCount} rows × {d.colCount} cols)
              </option>
            ))}
          </select>
        </div>

        <label className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0">
          <Upload className="w-3.5 h-3.5" />
          <span>{uploading ? 'Profiling CSV...' : 'Upload CSV Dataset'}</span>
          <input
            type="file"
            accept=".csv"
            onChange={handleCsvUpload}
            className="sr-only"
          />
        </label>
      </section>

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      )}

      {!activeDataset ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center space-y-2">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            No CSV datasets uploaded yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Upload a CSV dataset to profile distributions, inspect correlations, and train ML forecasts.
          </p>
        </div>
      ) : (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              ['Total Rows', activeDataset.profile.rowCount.toLocaleString()],
              ['Columns', String(activeDataset.profile.colCount)],
              ['Data Completeness', `${activeDataset.profile.completenessPct}%`],
              ['Detected Anomalies', String(activeDataset.profile.anomalies.length)],
            ].map(([label, val]) => (
              <div
                key={label}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4"
              >
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {label}
                </div>
                <div className="font-mono tabular-nums text-xl font-semibold text-slate-900 dark:text-white mt-1">
                  {val}
                </div>
              </div>
            ))}
          </div>

          {/* Exploratory Data Analysis Table */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Exploratory Data Profile
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 pr-4 font-medium">Column</th>
                    <th className="py-2.5 pr-4 font-medium">Type</th>
                    <th className="py-2.5 pr-4 font-medium text-right">Unique</th>
                    <th className="py-2.5 pr-4 font-medium text-right">Missing</th>
                    <th className="py-2.5 pr-4 font-medium text-right">Min</th>
                    <th className="py-2.5 pr-4 font-medium text-right">Mean</th>
                    <th className="py-2.5 pr-4 font-medium text-right">Max</th>
                    <th className="py-2.5 font-medium text-right">Std Dev</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {activeDataset.profile.columns.map((col) => (
                    <tr key={col.name} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-white">
                        {col.name}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-slate-500">
                        {col.type}
                      </td>
                      <td className="py-2.5 pr-4 font-mono tabular-nums text-right">
                        {col.uniqueCount}
                      </td>
                      <td className="py-2.5 pr-4 font-mono tabular-nums text-right">
                        {col.missingCount}
                      </td>
                      <td className="py-2.5 pr-4 font-mono tabular-nums text-right">
                        {col.min !== undefined ? col.min.toLocaleString() : '—'}
                      </td>
                      <td className="py-2.5 pr-4 font-mono tabular-nums text-right">
                        {col.mean !== undefined ? col.mean.toLocaleString() : '—'}
                      </td>
                      <td className="py-2.5 pr-4 font-mono tabular-nums text-right">
                        {col.max !== undefined ? col.max.toLocaleString() : '—'}
                      </td>
                      <td className="py-2.5 font-mono tabular-nums text-right">
                        {col.stdDev !== undefined ? col.stdDev.toLocaleString() : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {activeDataset.profile.correlations.length > 0 && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-3">
                  Top Pairwise Pearson Correlations
                </h3>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                  {activeDataset.profile.correlations.slice(0, 6).map((c) => (
                    <div
                      key={`${c.colA}-${c.colB}`}
                      className="flex items-center justify-between gap-2 py-2 px-3 rounded-lg bg-slate-50 dark:bg-slate-800/50"
                    >
                      <span className="truncate text-slate-700 dark:text-slate-300">
                        {c.colA} × {c.colB}
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-blue-700 dark:text-blue-400 shrink-0">
                        r = {c.r}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* ML Forecasting Studio */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Machine Learning Forecast Trainer
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Trains an OLS linear trend + exponential smoothing model with 95% confidence bands.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <select
                  value={targetCol}
                  onChange={(e) => setTargetCol(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                >
                  {numericColumns.map((c) => (
                    <option key={c.name} value={c.name}>
                      Target: {c.name}
                    </option>
                  ))}
                </select>

                <select
                  value={horizon}
                  onChange={(e) => setHorizon(Number(e.target.value))}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                >
                  {[2, 4, 6, 8].map((h) => (
                    <option key={h} value={h}>
                      Horizon: +{h} periods
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={handleRunForecast}
                  disabled={training || !targetCol}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <TrendingUp className="w-3.5 h-3.5" />
                  <span>{training ? 'Training Model...' : 'Train & Forecast'}</span>
                </button>
              </div>
            </div>

            {forecast ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                    <div className="text-slate-500 dark:text-slate-400">R-Squared Fit</div>
                    <div className="font-mono tabular-nums text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                      {forecast.metrics.rSquared}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                    <div className="text-slate-500 dark:text-slate-400">Trend Slope</div>
                    <div className="font-mono tabular-nums text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                      {forecast.metrics.slope >= 0 ? '+' : ''}
                      {forecast.metrics.slope.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                    <div className="text-slate-500 dark:text-slate-400">RMSE</div>
                    <div className="font-mono tabular-nums text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                      {forecast.metrics.rmse.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                    <div className="text-slate-500 dark:text-slate-400">MAE</div>
                    <div className="font-mono tabular-nums text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                      {forecast.metrics.mae.toLocaleString()}
                    </div>
                  </div>
                </div>

                <ForecastSvgChart forecast={forecast} />

                <div className="flex items-center gap-6 text-xs text-slate-500 dark:text-slate-400">
                  <span>Solid dark line: Actual observed</span>
                  <span>Dashed slate line: OLS fitted trend</span>
                  <span>Dashed blue line: Forward forecast + 95% confidence band</span>
                </div>

                {narrative && (
                  <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed pt-2 border-t border-slate-100 dark:border-slate-800">
                    {narrative}
                  </p>
                )}
              </div>
            ) : (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                Select a numeric target column and click &ldquo;Train & Forecast&rdquo; to evaluate trend fit and project forward horizons.
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
