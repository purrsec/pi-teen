import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectTaskMcpServers } from '../dist/config.js';
import { buildNetworkGuidance } from '../dist/runner.js';

const baseServers = {
	re: { transport: 'stdio', command: 'node', args: ['re.js'], env: { GHIDRA_HOME: '/var/lib/ghidra' } },
	evm: { transport: 'stdio', command: 'node', args: ['evm.js'], env: { EVM_ALLOW_INCIDENT_TX: '0' } },
	web: { transport: 'http', url: 'https://mcp.tavily.com/mcp/', headers: { Authorization: 'Bearer k' } },
};

test('keeps all servers when neither allowlist nor denylist is set', () => {
	const out = selectTaskMcpServers(baseServers, {});
	assert.deepEqual(Object.keys(out).sort(), ['evm', 're', 'web']);
});

test('disable_mcp removes web while preserving re and evm with merged mcp_env', () => {
	const out = selectTaskMcpServers(baseServers, {
		disable_mcp: ['web'],
		mcp_env: { EVM_SNAPSHOT_PATH: '/tmp/snap.json' },
	});
	assert.deepEqual(Object.keys(out).sort(), ['evm', 're']);
	assert.equal(out.evm.env.EVM_SNAPSHOT_PATH, '/tmp/snap.json');
	assert.equal(out.evm.env.EVM_ALLOW_INCIDENT_TX, '0');
	assert.equal(out.re.env.GHIDRA_HOME, '/var/lib/ghidra');
	assert.equal(baseServers.evm.env.EVM_SNAPSHOT_PATH, undefined, 'must not mutate base config');
});

test('mcp_servers allowlist restricts to listed servers only', () => {
	const out = selectTaskMcpServers(baseServers, { mcp_servers: ['re', 'web'] });
	assert.deepEqual(Object.keys(out).sort(), ['re', 'web']);
});

test('allowlist and denylist compose (denylist wins)', () => {
	const out = selectTaskMcpServers(baseServers, { mcp_servers: ['re', 'web'], disable_mcp: ['web'] });
	assert.deepEqual(Object.keys(out), ['re']);
});

test('network guidance adapts per task (offline vs web MCP vs open network)', () => {
	const offline = buildNetworkGuidance('none', ['re', 'evm']);
	assert.match(offline, /strictly offline/i);
	assert.doesNotMatch(offline, /mcp__web__/);

	const withWeb = buildNetworkGuidance('none', ['re', 'evm', 'web']);
	assert.match(withWeb, /mcp__web__/);
	assert.match(withWeb, /bash sandbox has NO direct internet/i);

	const openNet = buildNetworkGuidance('bridge', ['re', 'evm', 'web']);
	assert.equal(openNet, '');
});
