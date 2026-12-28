import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

const BOARD_POLL_MS = 15_000;

/** Shared cache key for the cross-project board. */
export function getRoadmapBoardQueryKey() {
  return ["roadmap", "board"] as const;
}

/** Every project's tickets with their derived column (`GET /api/roadmap/board`). */
export function useRoadmapBoardQuery() {
  return apiClient.roadmap.getRoadmapBoard.useQuery({
    queryKey: getRoadmapBoardQueryKey(),
    select: selectApiResponseBody,
    refetchInterval: BOARD_POLL_MS,
  });
}
