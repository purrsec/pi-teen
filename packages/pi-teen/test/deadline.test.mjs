import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPausableDeadline } from '../dist/deadline.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('fires after the budget when never paused', async () => {
	let fired = 0;
	const d = createPausableDeadline(60, () => fired++);
	d.start();
	await sleep(130);
	assert.equal(fired, 1);
	assert.equal(d.expired(), true);
});

test('paused time is excluded from the budget', async () => {
	let fired = 0;
	const d = createPausableDeadline(60, () => fired++);
	d.start();
	await sleep(20);
	d.pause();
	await sleep(200); // provider queue, far beyond the budget
	assert.equal(fired, 0, 'must not fire while paused');
	d.resume();
	assert.equal(fired, 0, 'still has budget left after resume');
	await sleep(120);
	assert.equal(fired, 1, 'fires once the remaining budget is actually spent');
	assert.ok(d.pausedMs() >= 190, `pausedMs ~200, got ${d.pausedMs()}`);
});

test('pause/resume are idempotent', async () => {
	let fired = 0;
	const d = createPausableDeadline(50, () => fired++);
	d.start();
	d.pause();
	d.pause();
	await sleep(80);
	d.resume();
	d.resume();
	await sleep(110);
	assert.equal(fired, 1);
});

test('stop prevents firing and pause is a no-op afterwards', async () => {
	let fired = 0;
	const d = createPausableDeadline(30, () => fired++);
	d.start();
	d.stop();
	d.pause();
	d.resume();
	await sleep(70);
	assert.equal(fired, 0);
});

test('budget already exhausted then paused still fires on resume', async () => {
	let fired = 0;
	const d = createPausableDeadline(40, () => fired++);
	d.start();
	await sleep(60); // window where the timer would fire, but pause immediately
	d.pause();
	await sleep(30);
	d.resume();
	await sleep(30);
	assert.equal(fired, 1);
});
