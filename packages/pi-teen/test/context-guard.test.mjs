import { test } from 'node:test';
import assert from 'node:assert/strict';
import { truncateMcpContent } from '../dist/mcp.js';
import { compactContextMessages } from '../dist/runner.js';

test('truncateMcpContent preserves small payloads and caps oversized MCP text', () => {
	const small = [{ type: 'text', text: 'hello world' }];
	assert.deepEqual(truncateMcpContent(small, 1000), small);

	const huge = [{ type: 'text', text: 'A'.repeat(20_000) + 'B'.repeat(20_000) }];
	const out = truncateMcpContent(huge, 4_000);
	assert.equal(out.length, 1);
	assert.match(out[0].text, /truncated MCP output/);
	assert.ok(out[0].text.startsWith('AAAA'));
	assert.ok(out[0].text.endsWith('BBBB'));
	assert.ok(out[0].text.length < 4_200);
});

test('compactContextMessages leaves normal sessions untouched and compacts only old toolResults when over threshold', () => {
	const mkTool = (label, len) => ({
		role: 'toolResult',
		toolCallId: label,
		toolName: 'bash',
		content: [{ type: 'text', text: `${label}:` + 'X'.repeat(len) }],
		isError: false,
		timestamp: 0,
	});
	const mkAsst = (txt) => ({ role: 'assistant', content: [{ type: 'text', text: txt }], timestamp: 0 });

	// Below threshold -> exact same array reference
	const smallMsgs = [mkTool('t1', 500), mkAsst('ok'), mkTool('t2', 500)];
	assert.equal(compactContextMessages(smallMsgs, 10_000, 2), smallMsgs);

	// Above threshold -> compacts old toolResult, preserves recent toolResult verbatim, never mutates input
	const msgs = [
		mkTool('old1', 5_000),
		mkAsst('step 1'),
		mkTool('old2', 5_000),
		mkAsst('step 2'),
		mkTool('recent', 5_000),
		mkAsst('step 3'),
	];
	const res = compactContextMessages(msgs, 8_000, 2);
	assert.notEqual(res, msgs);
	assert.match(res[0].content[0].text, /earlier tool output compacted/);
	assert.match(res[2].content[0].text, /earlier tool output compacted/);
	assert.equal(res[4].content[0].text, msgs[4].content[0].text, 'recent toolResult must stay verbatim');
	assert.equal(msgs[0].content[0].text.length, 5_005, 'must not mutate original message');
});
