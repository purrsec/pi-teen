/**
 * Deadline that can be paused, so time spent waiting on a provider (HTTP 429/503 queue,
 * backoff sleeps) is excluded from the task's wall-clock budget.
 *
 * While paused, the remaining budget is frozen: a task cannot be killed by a timeout it
 * never had the chance to use. Paused time is accumulated in `pausedMs()`.
 */
export interface PausableDeadline {
	/** Arm the timer (call once, right after construction). */
	start(): void;
	/** Freeze the budget (provider is queueing, not working). Idempotent. */
	pause(): void;
	/** Unfreeze and continue with the remaining budget. Idempotent. */
	resume(): void;
	/** Cancel for good (task finished). */
	stop(): void;
	/** Total time excluded from the budget so far, in ms. */
	pausedMs(): number;
	/** True once the deadline fired. */
	expired(): boolean;
}

export function createPausableDeadline(totalMs: number, onExpire: () => void): PausableDeadline {
	const total = Math.max(1, Math.floor(totalMs));
	let remaining = total;
	let runningSince = Date.now();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	let paused = false;
	let expired = false;
	let excludedMs = 0;
	let pausedAt = 0;

	const fire = () => {
		if (stopped || expired) return;
		expired = true;
		stopped = true;
		onExpire();
	};

	const arm = () => {
		timer = setTimeout(fire, Math.max(0, remaining));
	};

	return {
		start() {
			if (stopped || paused) return;
			runningSince = Date.now();
			arm();
		},
		pause() {
			if (paused || stopped) return;
			paused = true;
			if (timer !== undefined) clearTimeout(timer);
			timer = undefined;
			remaining = Math.max(0, remaining - (Date.now() - runningSince));
			pausedAt = Date.now();
		},
		resume() {
			if (!paused || stopped) return;
			paused = false;
			excludedMs += Date.now() - pausedAt;
			runningSince = Date.now();
			arm();
		},
		stop() {
			stopped = true;
			if (timer !== undefined) clearTimeout(timer);
			timer = undefined;
		},
		pausedMs() {
			return excludedMs;
		},
		expired() {
			return expired;
		},
	};
}
