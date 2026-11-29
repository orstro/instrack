import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareMetric,
  compareScans,
  deltaClass,
  describeChange,
  formatDateTime,
  formatDelta,
  formatNumber,
} from '../comparison.js';

test('first scan has no delta', () => {
  const result = compareScans(null, { followers: 12451, following: 842 });
  assert.equal(result.first, true);
  assert.equal(result.followers.status, 'first');
  assert.equal(result.followers.delta, null);
  assert.equal(formatDelta(result.followers), 'First scan');
});

test('increase and decrease use real saved values', () => {
  const previous = { followers: 12439, following: 842 };
  const next = { followers: 12451, following: 839 };
  const result = compareScans(previous, next);
  assert.equal(result.followers.status, 'changed');
  assert.equal(result.followers.delta, 12);
  assert.equal(formatDelta(result.followers), '+12');
  assert.equal(deltaClass(result.followers), 'is-positive');
  assert.equal(result.following.delta, -3);
  assert.equal(formatDelta(result.following), '-3');
  assert.equal(deltaClass(result.following), 'is-negative');
});

test('identical values report no change', () => {
  const result = compareScans({ followers: 100, following: 10 }, { followers: 100, following: 10 });
  assert.equal(result.followers.status, 'unchanged');
  assert.equal(result.following.status, 'unchanged');
  assert.equal(formatDelta(result.followers), 'No change');
});

test('missing statistics are unknown, never zero', () => {
  const result = compareScans({ followers: 100, following: null }, { followers: 100, following: 90 });
  assert.equal(result.following.status, 'unknown');
  assert.equal(result.following.delta, null);
  assert.equal(formatDelta(result.following), 'Unknown');
  assert.equal(formatNumber(null), 'Unknown');
  assert.equal(formatNumber(0), '0');
});

test('strings and NaN are not treated as numbers', () => {
  assert.equal(compareMetric('100', 120).status, 'unknown');
  assert.equal(compareMetric(100, Number.NaN).status, 'unknown');
});

test('change descriptions never claim a list of followers', () => {
  const comparison = compareMetric(100, 112);
  assert.equal(describeChange(comparison, 'Followers'), '+12 Followers');
  assert.doesNotMatch(describeChange(comparison, 'Followers'), /new followers/i);
});

test('date formatting handles invalid values', () => {
  assert.equal(formatDateTime('not-a-date'), 'Unknown');
  assert.notEqual(formatDateTime('2026-01-05T10:00:00.000Z'), 'Unknown');
});
