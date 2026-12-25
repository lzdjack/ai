/** Limits of 「同一个问题只修一遍」 (docs/06 §16.22 第 45 条). */
export interface SameSettings {
  /** a ticket worked on within so many days is compared with */
  days: number;
  /** at most so many are compared */
  max: number;
  /** from when it waits for its turn; then the ticket is made as ever */
  timeoutMs: number;
  /** how often one round hears of another report; 0: never */
  tellMax: number;
  /** shared with looking for the code (CC_AI_FIND_DAILY_TOKENS) */
  dailyTokens: number;
}
export const DEFAULT_SAME_SETTINGS: SameSettings = {
  days: 30,
  max: 20,
  timeoutMs: 60_000,
  tellMax: 5,
  dailyTokens: 500_000,
};
