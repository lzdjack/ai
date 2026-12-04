// What the official Token cost plugin answers to the page the core draws for it (06 §12, M2o-2):
// money in yuan, prices per million tokens, days in the plugin's time zone.

/** a model's price from a time on; the one in force when a step ran is the one it is charged at */
export interface TokenPrice {
  model: string;
  /** yuan per million tokens read (cache reads too) */
  input: number;
  /** yuan per million tokens written */
  output: number;
  from: string;
}

export interface TokenCostTicket {
  ticket_id: string;
  ticket_no: string;
  title: string;
  rounds: number;
  input: number;
  output: number;
  cost: number;
}

/** answer of the `summary` tool for one project */
export interface TokenCostSummary {
  days: number;
  today: { cost: number; tickets: number; rounds: number };
  period: { cost: number; per_day: number };
  per_ticket: { cost: number; tickets: number };
  /** the workspace's assistant answers, not in any ticket: the same for every project */
  assistant: { cost: number; today: number };
  daily: { day: string; cost: number }[];
  /** the tickets that cost the most in the period, most first */
  top: TokenCostTicket[];
  /** the price in force now of each model that has one */
  prices: TokenPrice[];
  /** models that ran in the period without a price: counted as ¥0 */
  unpriced: string[];
}
