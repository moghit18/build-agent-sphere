import type { DatasetColumnProfile, DatasetProfile } from '../db/schema.ts';
import { UserFacingError } from './resilience.ts';

export type DataRow = Record<string, string | number | null>;

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parseCsvText(csvText: string): {
  columns: string[];
  rows: DataRow[];
} {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    throw new UserFacingError('CSV must include a header row and at least one data row.');
  }

  const columns = parseCsvLine(lines[0]).map((c, idx) => c || `column_${idx + 1}`);
  const rows: DataRow[] = [];

  for (let r = 1; r < lines.length && r <= 2000; r++) {
    const values = parseCsvLine(lines[r]);
    const row: DataRow = {};
    for (let c = 0; c < columns.length; c++) {
      const col = columns[c];
      const raw = (values[c] ?? '').trim();
      if (raw === '' || raw.toLowerCase() === 'null' || raw.toLowerCase() === 'na') {
        row[col] = null;
      } else {
        const cleaned = raw.replace(/[$,%]/g, '');
        const num = Number(cleaned);
        if (!Number.isNaN(num) && cleaned !== '' && /^-?\d+(\.\d+)?$/.test(cleaned)) {
          row[col] = num;
        } else {
          row[col] = raw;
        }
      }
    }
    rows.push(row);
  }

  return { columns, rows };
}

function pearsonCorrelation(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return 0;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  return den === 0 ? 0 : Number((num / den).toFixed(3));
}

export function profileDataset(columns: string[], rows: DataRow[]): DatasetProfile {
  const rowCount = rows.length;
  const colCount = columns.length;
  let missingCells = 0;
  const colProfiles: DatasetColumnProfile[] = [];
  const numericSeries = new Map<string, number[]>();
  const anomalies: { rowIndex: number; column: string; value: number; zScore: number }[] = [];

  for (const col of columns) {
    let missingCount = 0;
    const values: (string | number)[] = [];
    const nums: number[] = [];

    for (const row of rows) {
      const v = row[col];
      if (v === null || v === undefined || v === '') {
        missingCount++;
        missingCells++;
      } else {
        values.push(v);
        if (typeof v === 'number') {
          nums.push(v);
        }
      }
    }

    const uniqueCount = new Set(values.map((v) => String(v))).size;
    const isNumeric = values.length > 0 && nums.length / values.length >= 0.8;

    if (isNumeric && nums.length > 0) {
      const min = Math.min(...nums);
      const max = Math.max(...nums);
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      const variance =
        nums.reduce((acc, val) => acc + (val - mean) ** 2, 0) / nums.length;
      const stdDev = Math.sqrt(variance);
      numericSeries.set(col, nums);

      if (stdDev > 0) {
        rows.forEach((row, idx) => {
          const val = row[col];
          if (typeof val === 'number') {
            const z = (val - mean) / stdDev;
            if (Math.abs(z) >= 2.0) {
              anomalies.push({
                rowIndex: idx + 1,
                column: col,
                value: Number(val.toFixed(2)),
                zScore: Number(z.toFixed(2)),
              });
            }
          }
        });
      }

      colProfiles.push({
        name: col,
        type: 'numeric',
        missingCount,
        uniqueCount,
        min: Number(min.toFixed(2)),
        max: Number(max.toFixed(2)),
        mean: Number(mean.toFixed(2)),
        stdDev: Number(stdDev.toFixed(2)),
      });
    } else {
      const isDate =
        values.length > 0 &&
        values.every((v) => !Number.isNaN(Date.parse(String(v))) && String(v).length >= 6);
      const freq = new Map<string, number>();
      for (const v of values) {
        const key = String(v);
        freq.set(key, (freq.get(key) ?? 0) + 1);
      }
      const topValues = [...freq.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([value, count]) => ({ value, count }));

      colProfiles.push({
        name: col,
        type: isDate ? 'date' : 'categorical',
        missingCount,
        uniqueCount,
        topValues,
      });
    }
  }

  const correlations: { colA: string; colB: string; r: number }[] = [];
  const numCols = [...numericSeries.keys()];
  for (let i = 0; i < numCols.length; i++) {
    for (let j = i + 1; j < numCols.length; j++) {
      const colA = numCols[i];
      const colB = numCols[j];
      const pairsA: number[] = [];
      const pairsB: number[] = [];
      for (const row of rows) {
        const a = row[colA];
        const b = row[colB];
        if (typeof a === 'number' && typeof b === 'number') {
          pairsA.push(a);
          pairsB.push(b);
        }
      }
      correlations.push({
        colA,
        colB,
        r: pearsonCorrelation(pairsA, pairsB),
      });
    }
  }

  correlations.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
  const totalCells = Math.max(1, rowCount * colCount);
  const completenessPct = Number(
    (((totalCells - missingCells) / totalCells) * 100).toFixed(1),
  );

  return {
    rowCount,
    colCount,
    missingCells,
    completenessPct,
    columns: colProfiles,
    correlations: correlations.slice(0, 10),
    anomalies: anomalies.slice(0, 12),
  };
}

export interface ForecastPoint {
  step: number;
  label: string;
  actual: number | null;
  fitted: number | null;
  forecast: number | null;
  lowerBound: number | null;
  upperBound: number | null;
}

export interface ForecastResult {
  targetColumn: string;
  labelColumn: string;
  modelType: 'OLS Linear Trend + Exponential Smoothing';
  horizon: number;
  metrics: {
    slope: number;
    intercept: number;
    rSquared: number;
    rmse: number;
    mae: number;
  };
  points: ForecastPoint[];
}

export function runTimeSeriesForecast(params: {
  rows: DataRow[];
  targetColumn: string;
  labelColumn?: string;
  horizon: number;
}): ForecastResult {
  const { rows, targetColumn, labelColumn, horizon } = params;
  const series: { label: string; y: number }[] = [];

  rows.forEach((row, idx) => {
    const val = row[targetColumn];
    if (typeof val === 'number') {
      const lbl =
        labelColumn && row[labelColumn] !== null && row[labelColumn] !== undefined
          ? String(row[labelColumn])
          : `P${idx + 1}`;
      series.push({ label: lbl, y: val });
    }
  });

  if (series.length < 3) {
    throw new UserFacingError(
      `Column "${targetColumn}" needs at least 3 numeric observations to train a forecast model.`,
    );
  }

  const n = series.length;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;

  for (let i = 0; i < n; i++) {
    const x = i;
    const y = series[i].y;
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }

  const denom = n * sumXX - sumX * sumX;
  const slope = denom === 0 ? 0 : (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  const meanY = sumY / n;

  let ssTot = 0;
  let ssRes = 0;
  let absErr = 0;

  const points: ForecastPoint[] = [];

  for (let i = 0; i < n; i++) {
    const y = series[i].y;
    const yHat = slope * i + intercept;
    const err = y - yHat;
    ssTot += (y - meanY) ** 2;
    ssRes += err * err;
    absErr += Math.abs(err);

    points.push({
      step: i + 1,
      label: series[i].label,
      actual: Number(y.toFixed(2)),
      fitted: Number(yHat.toFixed(2)),
      forecast: null,
      lowerBound: null,
      upperBound: null,
    });
  }

  const rSquared = ssTot === 0 ? 1 : Math.max(0, 1 - ssRes / ssTot);
  const rmse = Math.sqrt(ssRes / n);
  const mae = absErr / n;

  // Exponential smoothing level adjustment blended with linear trend
  const alpha = 0.45;
  let level = series[0].y;
  for (let i = 1; i < n; i++) {
    level = alpha * series[i].y + (1 - alpha) * (level + slope);
  }

  for (let h = 1; h <= horizon; h++) {
    const idx = n - 1 + h;
    const linearProj = slope * idx + intercept;
    const smoothedProj = level + slope * h;
    const blended = 0.55 * linearProj + 0.45 * smoothedProj;
    const margin = 1.96 * rmse * Math.sqrt(1 + h / n);

    points.push({
      step: idx + 1,
      label: `F+${h}`,
      actual: null,
      fitted: null,
      forecast: Number(blended.toFixed(2)),
      lowerBound: Number((blended - margin).toFixed(2)),
      upperBound: Number((blended + margin).toFixed(2)),
    });
  }

  return {
    targetColumn,
    labelColumn: labelColumn || 'Period',
    modelType: 'OLS Linear Trend + Exponential Smoothing',
    horizon,
    metrics: {
      slope: Number(slope.toFixed(4)),
      intercept: Number(intercept.toFixed(2)),
      rSquared: Number(rSquared.toFixed(4)),
      rmse: Number(rmse.toFixed(2)),
      mae: Number(mae.toFixed(2)),
    },
    points,
  };
}
