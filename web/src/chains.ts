export interface Chain {
  /** Decimal chain id, or 'other' for one the user types. */
  id: string;
  name: string;
  symbol: string;
}

/** The networks kagi names; dev builds add the stack's Anvil. */
export const CHAINS: Chain[] = [
  { id: '1', name: 'Ethereum', symbol: 'ETH' },
  { id: '11155111', name: 'Sepolia', symbol: 'ETH' },
  { id: '8453', name: 'Base', symbol: 'ETH' },
  { id: '10', name: 'OP Mainnet', symbol: 'ETH' },
  { id: '42161', name: 'Arbitrum One', symbol: 'ETH' },
  { id: '137', name: 'Polygon', symbol: 'POL' },
  ...(import.meta.env.DEV ? [{ id: '31337', name: 'Anvil (dev)', symbol: 'ETH' }] : []),
  { id: 'other', name: 'Other…', symbol: '' },
];

/** The named networks, without 'other'. */
export const NETWORKS = CHAINS.filter((c) => c.id !== 'other');
