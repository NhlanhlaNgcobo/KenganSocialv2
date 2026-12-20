import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobIsStale, SPOKEN_LANGUAGES } from '../../src/routes/ai-edit.ts';
import { timeLeft, STALE_AFTER_MS } from '../../src/services/ai-edit/jobs.js';

test('AI Edit: a processing job with no update for 30 minutes is treated as lost', () => {
    const now = Date.parse('2026-12-20T20:00:00Z');
    const at = (minutesAgo: number) => new Date(now - minutesAgo * 60000).toISOString();
    assert.equal(STALE_AFTER_MS, 30 * 60000);
    assert.equal(jobIsStale({ status: 'processing', updatedAt: at(31) }, now), true);
    assert.equal(jobIsStale({ status: 'processing', updatedAt: at(4) }, now), false, 'heartbeat every 5 min keeps it alive');
    assert.equal(jobIsStale({ status: 'completed', updatedAt: at(600) }, now), false);
    assert.equal(jobIsStale({ status: 'failed', updatedAt: at(600) }, now), false);
    assert.equal(jobIsStale({ status: 'processing' }, now), false, 'no timestamp: leave it');
});

test('AI Edit: transcription time left reads plainly', () => {
    assert.equal(timeLeft(null), '');
    assert.equal(timeLeft(40), 'under a minute left');
    assert.equal(timeLeft(150), 'about 3 min left');
});

test('AI Edit: spoken languages are Whisper codes, auto first', () => {
    assert.equal(SPOKEN_LANGUAGES[0], 'auto');
    assert.ok(SPOKEN_LANGUAGES.includes('en') && SPOKEN_LANGUAGES.includes('af'));
    assert.ok(SPOKEN_LANGUAGES.every((c: string) => c === 'auto' || /^[a-z]{2}$/.test(c)));
});
