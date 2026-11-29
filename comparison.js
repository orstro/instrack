/**
 * Pure comparison helpers. No browser APIs are used here so these rules can be
 * unit tested on their own.
 */

/** Returns true only for real, finite numbers (never strings, NaN or 0-as-fallback). */
export function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Compare a single metric.
 * Status values: 'first' | 'unknown' | 'unchanged' | 'changed'
 */
export function compareMetric(previousValue, nextValue, isFirstScan = false) {
  const previous = isNumber(previousValue) ? previousValue : null;
  const current = isNumber(nextValue) ? nextValue : null;

  if (isFirstScan) {
    return { status: 'first', delta: null, previous, current };
  }

  if (previous === null || current === null) {
    return { status: 'unknown', delta: null, previous, current };
  }

  const delta = current - previous;
  return {
    status: delta === 0 ? 'unchanged' : 'changed',
    delta,
    previous,
    current,
  };
}

/**
 * Compare two saved scans. A missing previous scan means this is the first scan.
 */
export function compareScans(previousScan, nextScan) {
  const isFirst = !previousScan;
  return {
    first: isFirst,
    followers: compareMetric(
      previousScan?.followers ?? null,
      nextScan?.followers ?? null,
      isFirst,
    ),
    following: compareMetric(
      previousScan?.following ?? null,
      nextScan?.following ?? null,
      isFirst,
    ),
  };
}

/** Format a count for display. Unknown values are never shown as zero. */
export function formatNumber(value) {
  return isNumber(value) ? new Intl.NumberFormat(undefined).format(value) : 'Unknown';
}

/** Format a comparison as short text, e.g. '+12' or 'No change'. */
export function formatDelta(comparison) {
  if (!comparison) return 'Unknown';
  switch (comparison.status) {
    case 'first':
      return 'First scan';
    case 'unknown':
      return 'Unknown';
    case 'unchanged':
      return 'No change';
    case 'changed':
      return `${comparison.delta > 0 ? '+' : ''}${formatNumber(comparison.delta)}`;
    default:
      return 'Unknown';
  }
}

/** Semantic class for styling a comparison. */
export function deltaClass(comparison) {
  if (!comparison) return 'is-muted';
  switch (comparison.status) {
    case 'changed':
      return comparison.delta > 0 ? 'is-positive' : 'is-negative';
    case 'first':
    case 'unchanged':
      return 'is-neutral';
    default:
      return 'is-muted';
  }
}

/** Human readable description used in details (kept deliberately factual). */
export function describeChange(comparison, noun) {
  if (!comparison) return `${noun}: unknown`;
  switch (comparison.status) {
    case 'first':
      return `First scan — no earlier value to compare`;
    case 'unknown':
      return `${noun} change unavailable`;
    case 'unchanged':
      return `No change in ${noun}`;
    case 'changed': {
      const delta = formatDelta(comparison);
      return `${delta} ${noun}`;
    }
    default:
      return `${noun}: unknown`;
  }
}

export function formatDateTime(value) {
  if (!value || Number.isNaN(new Date(value).getTime())) return 'Unknown';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

export function formatDate(value) {
  if (!value || Number.isNaN(new Date(value).getTime())) return 'Unknown';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(value));
}
