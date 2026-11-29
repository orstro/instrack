/** Small Chart.js wrapper for the follower history graph. */

import { formatNumber, formatDateTime } from './comparison.js?v=3';

let activeChart = null;

function themeColors() {
  const styles = getComputedStyle(document.documentElement);
  const read = (name, fallback) => styles.getPropertyValue(name).trim() || fallback;
  return {
    grid: read('--chart-grid', 'rgba(120,120,130,0.15)'),
    text: read('--muted', '#71717a'),
    line: read('--accent-strong', '#c13584'),
    fill: read('--chart-fill', 'rgba(193,53,132,0.12)'),
  };
}

export function destroyChart() {
  if (activeChart) {
    activeChart.destroy();
    activeChart = null;
  }
}

/**
 * Render follower counts over time. Returns false when there is not enough
 * data or Chart.js could not be loaded (e.g. offline).
 */
export function renderFollowersChart(canvas, scans) {
  destroyChart();
  if (!canvas || !window.Chart) return false;

  const points = scans
    .filter((scan) => typeof scan.followers === 'number' && Number.isFinite(scan.followers))
    .slice(-40);

  if (points.length < 2) return false;

  const colors = themeColors();
  activeChart = new window.Chart(canvas, {
    type: 'line',
    data: {
      labels: points.map((scan) => formatDateTime(scan.scannedAt)),
      datasets: [{
        label: 'Followers',
        data: points.map((scan) => scan.followers),
        borderColor: colors.line,
        backgroundColor: colors.fill,
        borderWidth: 2,
        pointRadius: points.length > 20 ? 2 : 3,
        pointHoverRadius: 5,
        tension: 0.25,
        fill: true,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (context) => `${formatNumber(context.parsed.y)} followers`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: colors.text, maxTicksLimit: 6, font: { size: 11 } },
        },
        y: {
          grid: { color: colors.grid },
          ticks: {
            color: colors.text,
            font: { size: 11 },
            callback: (value) => formatNumber(value),
          },
        },
      },
    },
  });

  return true;
}
