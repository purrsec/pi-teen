import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectToolLoop } from '../dist/recorder.js';

const asstCall = (name, args) => ({
	role: 'assistant',
	content: [{ type: 'toolCall', id: 'c1', name, arguments: args }],
});

test('edit-compile-edit-compile cycle is NOT flagged as a loop', () => {
	const msgs = [
		asstCall('write', { path: 'scratch.lean', content: 'v1' }),
		asstCall('bash', { command: 'lean scratch.lean' }),
		asstCall('edit', { path: 'scratch.lean', oldText: 'v1', newText: 'v2' }),
		asstCall('bash', { command: 'lean scratch.lean' }),
		asstCall('edit', { path: 'scratch.lean', oldText: 'v2', newText: 'v3' }),
		asstCall('bash', { command: 'lean scratch.lean' }),
		asstCall('edit', { path: 'scratch.lean', oldText: 'v3', newText: 'v4' }),
		asstCall('bash', { command: 'lean scratch.lean' }),
	];
	const res = detectToolLoop(msgs, 3);
	assert.equal(res.isLoop, false);
	assert.equal(res.maxRepeatCount, 1);
	assert.equal(res.totalToolCalls, 8);
});

test('3 identical non-mutating calls without edits ARE flagged as a loop', () => {
	const msgs = [
		asstCall('bash', { command: 'lean scratch.lean' }),
		asstCall('bash', { command: 'lean scratch.lean' }),
		asstCall('bash', { command: 'lean scratch.lean' }),
	];
	const res = detectToolLoop(msgs, 3);
	assert.equal(res.isLoop, true);
	assert.equal(res.maxRepeatCount, 3);
});

test('alternating read/ls without any edit still trips loop detection', () => {
	const msgs = [
		asstCall('read', { path: 'a.c' }),
		asstCall('ls', { path: '.' }),
		asstCall('read', { path: 'a.c' }),
		asstCall('ls', { path: '.' }),
		asstCall('read', { path: 'a.c' }),
	];
	const res = detectToolLoop(msgs, 3);
	assert.equal(res.isLoop, true);
	assert.equal(res.maxRepeatCount, 3);
});

test('3 identical write calls in a row still trip loop detection', () => {
	const msgs = [
		asstCall('write', { path: 'x.txt', content: 'same' }),
		asstCall('write', { path: 'x.txt', content: 'same' }),
		asstCall('write', { path: 'x.txt', content: 'same' }),
	];
	const res = detectToolLoop(msgs, 3);
	assert.equal(res.isLoop, true);
	assert.equal(res.maxRepeatCount, 3);
});
