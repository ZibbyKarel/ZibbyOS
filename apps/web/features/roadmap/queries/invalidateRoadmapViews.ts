import type { QueryClient } from "@tanstack/react-query";
import { getInboxItemsQueryKey } from "../../inbox/queries/useInboxItemsQuery";
import { getRoadmapBoardQueryKey } from "./useRoadmapBoardQuery";
import { ROADMAP_ITEM_ROOT_KEY } from "./useRoadmapItemQuery";

/** The cross-project views of a ticket, refreshed after every change to one. */
export function invalidateRoadmapViews(qc: QueryClient) {
  for (const queryKey of [
    getRoadmapBoardQueryKey(),
    ROADMAP_ITEM_ROOT_KEY,
    getInboxItemsQueryKey(),
  ]) {
    void qc.invalidateQueries({ queryKey });
  }
}
