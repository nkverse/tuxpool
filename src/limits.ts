/**
 * The config maxima: the one place `roots` and `branch` stop being floors.
 *
 * A Slot may grow past its starting shape until every reachable Bucket is
 * saturated or spent, so "as much as possible" needs one hard ceiling shared by
 * the runner, the tree builder and the pool config validators. Keeping the two
 * numbers here means a validator and the growth loop can never disagree.
 */

/** The most Root trees one Slot may hold. */
export const MAX_ROOTS = 20;

/** The most Children one Root may carry. */
export const MAX_BRANCH = 10;

/**
 * The widest explicit early-rotation threshold accepted: above the maximum forest
 * it means "rotate whenever the runner's own Bucket is dry".
 */
export const MAX_ROTATE_BELOW = 1000;
