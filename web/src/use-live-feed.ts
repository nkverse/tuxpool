import { useEffect, useState } from "react";

import { startLiveFeed } from "./feed.ts";
import type { FeedStatus } from "./feed.ts";
import type { PoolSnapshot } from "@tuxpool/protocol";

export interface LiveFeedState {
  status: FeedStatus;
  /** The whole snapshot, replaced on every `hello`/`snapshot`; never merged. */
  snapshot: PoolSnapshot | null;
  /** When the browser received the last snapshot. */
  lastSnapshotAt: number | null;
}

const INITIAL: LiveFeedState = {
  status: "connecting",
  snapshot: null,
  lastSnapshotAt: null,
};

/** Own one live feed for the lifetime of the calling component. */
export function useLiveFeed(): LiveFeedState {
  const [state, setState] = useState<LiveFeedState>(INITIAL);

  useEffect(() => {
    setState(INITIAL);
    return startLiveFeed({
      onSnapshot: (snapshot, lastSnapshotAt) => {
        setState({ status: "live", snapshot, lastSnapshotAt });
      },
      onStatus: status => {
        setState(current =>
          current.status === status ? current : { ...current, status },
        );
      },
    });
  }, []);

  return state;
}
