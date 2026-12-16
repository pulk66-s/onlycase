import { memo, type ReactNode } from "react";

/**
 * Renders `children()`, but skips it while `frozen`: React keeps the last committed output, the function is not even
 * called (no element is built) and none of the components below re-render. Unfrozen, it renders again with the latest
 * state, as the function closes over it.
 *
 * For a part of the page hidden by a full-screen overlay (the opening stage): every state change of the opening (job,
 * refreshed case, collection, quests) otherwise re-renders the whole page behind it, which is invisible work that steals
 * frames from the animation. The frozen part still runs its own state, effects and context updates.
 */
export const Frozen = memo(
  function Frozen({ children }: { frozen: boolean; children: () => ReactNode }) {
    return children();
  },
  (_prev, next) => next.frozen,
);
