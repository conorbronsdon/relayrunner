// How a provider's runner catalog is laid out as a price grid (systems by vCPUs) or a price chart
// (price against vCPUs, a line per system). The web app's provider pages and the site's
// integration pages both draw from these, so a runner lands in the same cell and at the same
// point on each.

import type { CatalogRow, CatalogRunner } from "./runner-catalog.ts";

export type GridRow<C extends CatalogRunner> = Omit<CatalogRow, "runners"> & { cells: C[] };

/** The rows with their cells, the vCPU columns the grid shows, and the price range. */
export function priceLayout<C extends CatalogRunner>(rows: GridRow<C>[]) {
  // macOS comes in a machine or two, not a vCPU ladder: when its sizes aren't columns the other
  // rows have, it fills columns in order instead.
  const ladders = rows.filter((row) => row.platform !== "macos");
  const columns = [
    ...new Set(
      (ladders.length ? ladders : rows).flatMap((row) =>
        row.cells.flatMap((cell) => (cell.size ? [cell.size.vcpus] : [])),
      ),
    ),
  ].sort((a, b) => a - b);
  const prices = rows.flatMap((row) => row.cells.flatMap((cell) => (cell.usd ? [cell.usd] : [])));
  return { rows, columns, low: Math.min(...prices), high: Math.max(...prices) };
}

/** A catalog's rows as grid rows, each runner a cell. */
export const catalogRows = (catalog: CatalogRow[]): GridRow<CatalogRunner>[] =>
  catalog.map(({ runners, ...row }) => ({ ...row, cells: runners }));

/** Where each of a row's runners goes in the grid, by column. `bySize` when they sit by vCPUs. */
export function placed<C extends CatalogRunner>(cells: C[], columns: number[]) {
  const slots: (C | null)[] = columns.map(() => null);
  const sizes = cells.map((cell) => cell.size?.vcpus);
  const bySize =
    new Set(sizes).size === cells.length && sizes.every((n) => n && columns.includes(n));
  cells.forEach((cell, i) => {
    const at = bySize ? columns.indexOf(cell.size!.vcpus) : i;
    if (at < slots.length && !slots[at]) slots[at] = cell;
  });
  return { slots, bySize };
}

/** How strongly a cell is tinted, in percent: darker costs more, on a log scale. */
export const gridShade = (usd: number, low: number, high: number) =>
  high > low ? 8 + (40 * Math.log(usd / low)) / Math.log(high / low) : 20;

// The chart's drawing area, in SVG units.
export const CHART_W = 720;
export const CHART_H = 300;
const PAD = { left: 52, right: 104, top: 12, bottom: 28 };

type Sized = CatalogRunner & { usd: number; size: NonNullable<CatalogRunner["size"]> };

/**
 * Price against vCPUs on doubling scales: each row's priced runners as points, whether a line joins
 * them, the axes' ticks and where each line's name goes.
 */
export function priceChart<C extends CatalogRunner>({
  rows,
  low,
  high,
}: {
  rows: GridRow<C>[];
  low: number;
  high: number;
}) {
  const sized = rows.map((row) => {
    const points = row.cells
      .filter((cell): cell is C & Sized => Boolean(cell.usd && cell.size))
      .sort((a, b) => a.size.vcpus - b.size.vcpus);
    // A line joins a row's runners only when they climb in size and price; macOS's machines and
    // GitHub's two GPU runners stay dots.
    const ladder =
      points.length > 1 &&
      points.every(
        (p, i) =>
          i === 0 || (p.size.vcpus > points[i - 1]!.size.vcpus && p.usd >= points[i - 1]!.usd),
      );
    return { ...row, points, ladder };
  });
  const vcpus = sized.flatMap((row) => row.points.map((p) => p.size.vcpus));
  const minX = Math.min(...vcpus);
  const maxX = Math.max(...vcpus, minX * 2);
  const x = (n: number) =>
    PAD.left + (Math.log(n / minX) / Math.log(maxX / minX)) * (CHART_W - PAD.left - PAD.right);
  const top = Math.max(high, low * 2);
  const y = (usd: number) =>
    CHART_H -
    PAD.bottom -
    (Math.log(usd / low) / Math.log(top / low)) * (CHART_H - PAD.top - PAD.bottom);
  // Lines are named at their ends; rows that are only dots get a legend under the chart.
  const labelY = spreadLabels(
    sized.map((row) => (row.ladder ? y(row.points.at(-1)!.usd) + 4 : -Infinity)),
  );
  return {
    pad: PAD,
    x,
    y,
    rows: sized.map((row, i) => ({ ...row, labelY: labelY[i]! })),
    xTicks: doublings(minX, maxX),
    yTicks: priceTicks(low, top),
    others: sized.filter((row) => row.points.length && !row.ladder),
  };
}

/** Label heights moved apart so no two lines' names overlap, each kept as near its line as it can. */
function spreadLabels(ys: number[], gap = 13) {
  const order = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < order.length; k++) order[k]!.y = Math.max(order[k]!.y, order[k - 1]!.y + gap);
  const out = [...ys];
  for (const { y, i } of order) out[i] = y;
  return out;
}

/** 1, 2, 4 … up to `max`, and `max` itself when it isn't a doubling (96). */
function doublings(min: number, max: number) {
  const ticks: number[] = [];
  for (let n = min; n <= max; n *= 2) ticks.push(n);
  if (ticks.at(-1) !== max) ticks.push(max);
  return ticks;
}

/** Round prices between `low` and `high`: $0.001, $0.002, $0.005, $0.01 … */
function priceTicks(low: number, high: number) {
  const ticks: number[] = [];
  for (let decade = 0.0001; decade < 10; decade *= 10)
    for (const step of [1, 2, 5]) {
      const usd = Number((decade * step).toPrecision(1));
      if (usd >= low * 0.9 && usd <= high * 1.1) ticks.push(usd);
    }
  return ticks;
}
