/**
 * The config maxima: the one place `roots` and `branch` stop being floors.
 *
 * A Slot may grow past its starting shape until every reachable Bucket is
 * saturated or spent, so "as much as possible" needs one hard ceiling shared by
 * the runner and the tree builder. Keeping the two numbers here means a growth
 * loop and its callers can never disagree.
 */

/**
 * The metered changes a fresh Bucket has in a day.
 *
 * A Slot's Roots are the only purchases that come out of its own address: each
 * Root costs one change, and its Children are metered on that Root's egress. So
 * the most Roots a Slot can start with is the allowance itself, and a config or
 * start that asks for more is refused by name rather than failing hours later as
 * "budget exhausted". This is deliberately separate from `MAX_ROOTS`: that one is
 * the forest's growth ceiling, and a slot that has already bought its Roots may
 * still grow its forest past the starting shape.
 */
export const DAILY_ROOT_CHANGES = 10;

/** The most Root trees one Slot may hold. */
export const MAX_ROOTS = 20;

/** The most Children one Root may carry. */
export const MAX_BRANCH = 10;

/**
 * The widest explicit early-rotation threshold accepted: above the maximum forest
 * it means "rotate whenever the runner's own Bucket is dry".
 */
export const MAX_ROTATE_BELOW = 1000;
