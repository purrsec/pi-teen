export interface ChainInfo {
	canonical: string;
	chainId: number;
	rpcEnvVars: readonly string[];
	aliases: readonly string[];
}

export const KNOWN_CHAINS: readonly ChainInfo[] = [
	{
		canonical: "ethereum",
		chainId: 1,
		rpcEnvVars: ["RPC_ETHEREUM", "RPC_ETH", "RPC_MAINNET"],
		aliases: ["ethereum", "eth", "mainnet", "ethereum-mainnet", "1"],
	},
	{
		canonical: "bsc",
		chainId: 56,
		rpcEnvVars: ["RPC_BSC", "RPC_BNB"],
		aliases: ["bsc", "bnb", "binance", "bnb-chain", "bnbchain", "56"],
	},
	{
		canonical: "arbitrum",
		chainId: 42161,
		rpcEnvVars: ["RPC_ARBITRUM", "RPC_ARB", "RPC_ARBITRUM_ONE"],
		aliases: ["arbitrum", "arb", "arbitrum-one", "arbitrum_one", "arb1", "42161"],
	},
	{
		canonical: "base",
		chainId: 8453,
		rpcEnvVars: ["RPC_BASE"],
		aliases: ["base", "base-mainnet", "8453"],
	},
	{
		canonical: "polygon",
		chainId: 137,
		rpcEnvVars: ["RPC_POLYGON", "RPC_MATIC"],
		aliases: ["polygon", "matic", "polygon-pos", "pos", "137"],
	},
	{
		canonical: "optimism",
		chainId: 10,
		rpcEnvVars: ["RPC_OPTIMISM", "RPC_OP"],
		aliases: ["optimism", "op", "op-mainnet", "10"],
	},
	{
		canonical: "avalanche",
		chainId: 43114,
		rpcEnvVars: ["RPC_AVALANCHE", "RPC_AVAX"],
		aliases: ["avalanche", "avax", "avax-c", "c-chain", "43114"],
	},
	{
		canonical: "linea",
		chainId: 59144,
		rpcEnvVars: ["RPC_LINEA"],
		aliases: ["linea", "linea-mainnet", "59144"],
	},
	{
		canonical: "sonic",
		chainId: 146,
		rpcEnvVars: ["RPC_SONIC"],
		aliases: ["sonic", "sonic-mainnet", "146"],
	},
	{
		canonical: "fantom",
		chainId: 250,
		rpcEnvVars: ["RPC_FANTOM", "RPC_FTM"],
		aliases: ["fantom", "ftm", "opera", "250"],
	},
	{
		canonical: "gnosis",
		chainId: 100,
		rpcEnvVars: ["RPC_GNOSIS", "RPC_XDAI"],
		aliases: ["gnosis", "xdai", "100"],
	},
	{
		canonical: "blast",
		chainId: 81457,
		rpcEnvVars: ["RPC_BLAST"],
		aliases: ["blast", "81457"],
	},
	{
		canonical: "scroll",
		chainId: 534352,
		rpcEnvVars: ["RPC_SCROLL"],
		aliases: ["scroll", "534352"],
	},
	{
		canonical: "zksync",
		chainId: 324,
		rpcEnvVars: ["RPC_ZKSYNC"],
		aliases: ["zksync", "zksync-era", "era", "324"],
	},
	{
		canonical: "mantle",
		chainId: 5000,
		rpcEnvVars: ["RPC_MANTLE"],
		aliases: ["mantle", "5000"],
	},
	{
		canonical: "celo",
		chainId: 42220,
		rpcEnvVars: ["RPC_CELO"],
		aliases: ["celo", "42220"],
	},
	{
		canonical: "cronos",
		chainId: 25,
		rpcEnvVars: ["RPC_CRONOS"],
		aliases: ["cronos", "cro", "25"],
	},
	{
		canonical: "moonbeam",
		chainId: 1284,
		rpcEnvVars: ["RPC_MOONBEAM"],
		aliases: ["moonbeam", "glmr", "1284"],
	},
	{
		canonical: "berachain",
		chainId: 80094,
		rpcEnvVars: ["RPC_BERACHAIN", "RPC_BERA"],
		aliases: ["berachain", "bera", "80094"],
	},
	{
		canonical: "unichain",
		chainId: 130,
		rpcEnvVars: ["RPC_UNICHAIN"],
		aliases: ["unichain", "130"],
	},
	{
		canonical: "arbitrum-nova",
		chainId: 42170,
		rpcEnvVars: ["RPC_ARBITRUM_NOVA"],
		aliases: ["arbitrum-nova", "arbitrum_nova", "nova", "42170"],
	},
	{
		canonical: "sepolia",
		chainId: 11155111,
		rpcEnvVars: ["RPC_SEPOLIA"],
		aliases: ["sepolia", "11155111"],
	},
];

const ALIAS_MAP = new Map<string, ChainInfo>();
for (const chain of KNOWN_CHAINS) {
	ALIAS_MAP.set(chain.canonical, chain);
	ALIAS_MAP.set(String(chain.chainId), chain);
	for (const alias of chain.aliases) {
		ALIAS_MAP.set(alias.toLowerCase(), chain);
	}
}

export function resolveChain(input: string): ChainInfo | null {
	const key = input.trim().toLowerCase();
	if (!key) return null;
	const known = ALIAS_MAP.get(key);
	if (known) return known;
	if (/^\d+$/.test(key)) {
		const id = Number.parseInt(key, 10);
		if (Number.isSafeInteger(id) && id > 0) {
			return {
				canonical: `chain-${id}`,
				chainId: id,
				rpcEnvVars: [`RPC_CHAIN_${id}`],
				aliases: [key],
			};
		}
	}
	return null;
}

export function normalizeChainName(input: string): string {
	const info = resolveChain(input);
	return info ? info.canonical : input.trim().toLowerCase();
}

export function getRpcUrlForChain(
	chainInput: string,
	env: NodeJS.ProcessEnv = process.env,
): { chain: ChainInfo | null; rpcUrl: string | undefined; checkedVars: string[] } {
	const chain = resolveChain(chainInput);
	const checkedVars: string[] = [];
	if (chain) {
		for (const envVar of chain.rpcEnvVars) {
			checkedVars.push(envVar);
			const val = env[envVar]?.trim();
			if (val) return { chain, rpcUrl: val, checkedVars };
		}
	} else {
		const sanitized = chainInput.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_");
		if (sanitized) {
			const envVar = `RPC_${sanitized}`;
			checkedVars.push(envVar);
			const val = env[envVar]?.trim();
			if (val) return { chain: null, rpcUrl: val, checkedVars };
		}
	}
	const fallback = env.EVM_RPC_URL?.trim();
	if (fallback) return { chain, rpcUrl: fallback, checkedVars };
	return { chain, rpcUrl: undefined, checkedVars };
}

export const EIP1967_SLOTS: Readonly<Record<string, string>> = {
	"eip1967.implementation": "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
	implementation: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
	"eip1967.admin": "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103",
	admin: "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103",
	"eip1967.beacon": "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
	beacon: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
	"eip1967.rollback": "0x4910fdfa16fed3260ed0e7147f7cc6da11a60208b5b9406d12a635614ffd9143",
	"eip1822.proxiable": "0xc5f16f0fcc639fa48a6947836d9850f504798523bf8c9a3a87d5876cf622bcf7",
};

export function normalizeAddress(input: string): string {
	const s = input.trim().toLowerCase();
	if (!/^0x[0-9a-f]{40}$/.test(s)) {
		throw new Error(`Invalid EVM address "${input}": expected 0x followed by 40 hex characters.`);
	}
	return s;
}

export function normalizeTxHash(input: string): string {
	const s = input.trim().toLowerCase();
	if (!/^0x[0-9a-f]{64}$/.test(s)) {
		throw new Error(`Invalid transaction hash "${input}": expected 0x followed by 64 hex characters.`);
	}
	return s;
}

export function normalizeSlot(input: string): string {
	const raw = input.trim().toLowerCase();
	if (!raw) {
		throw new Error("Storage slot must be a non-empty hex value, decimal integer, or EIP-1967 slot alias.");
	}
	const alias = EIP1967_SLOTS[raw];
	if (alias) return alias;
	if (/^0x[0-9a-f]+$/.test(raw)) {
		const hex = raw.slice(2);
		if (hex.length > 64) {
			throw new Error(`Invalid storage slot "${input}": exceeds 32 bytes (64 hex chars).`);
		}
		return `0x${hex.padStart(64, "0")}`;
	}
	if (/^\d+$/.test(raw)) {
		const hex = BigInt(raw).toString(16);
		if (hex.length > 64) {
			throw new Error(`Invalid storage slot "${input}": exceeds 256-bit range.`);
		}
		return `0x${hex.padStart(64, "0")}`;
	}
	throw new Error(
		`Invalid storage slot "${input}": expected 0x-prefixed hex, decimal integer, or alias (${Object.keys(EIP1967_SLOTS).join(", ")}).`,
	);
}

export function normalizeWord32(input: string): string {
	const raw = input.trim().toLowerCase();
	if (!raw || raw === "0x") return `0x${"0".repeat(64)}`;
	if (/^0x[0-9a-f]+$/.test(raw)) {
		const hex = raw.slice(2);
		if (hex.length <= 64) return `0x${hex.padStart(64, "0")}`;
	}
	return raw;
}

export function normalizeHexData(input: string): string {
	const raw = input.trim().toLowerCase();
	if (raw === "" || raw === "0x") return "0x";
	if (!/^0x[0-9a-f]*$/.test(raw) || raw.length % 2 !== 0) {
		throw new Error(`Invalid hex calldata "${input}": expected 0x followed by an even number of hex characters.`);
	}
	return raw;
}

const NAMED_BLOCK_TAGS = new Set(["latest", "earliest", "pending", "safe", "finalized"]);

export function normalizeBlockTag(block?: string | number | null): string {
	if (block === undefined || block === null || block === "") return "latest";
	if (typeof block === "number") {
		if (!Number.isInteger(block) || block < 0) {
			throw new Error(`Invalid block number ${block}: expected non-negative integer.`);
		}
		return `0x${block.toString(16)}`;
	}
	const raw = block.trim().toLowerCase();
	if (!raw) return "latest";
	if (NAMED_BLOCK_TAGS.has(raw)) return raw;
	if (/^0x[0-9a-f]+$/.test(raw)) return `0x${BigInt(raw).toString(16)}`;
	if (/^\d+$/.test(raw)) return `0x${BigInt(raw).toString(16)}`;
	throw new Error(`Invalid block specifier "${block}": expected block number, 0x hex, or tag (latest|safe|finalized|earliest|pending).`);
}
