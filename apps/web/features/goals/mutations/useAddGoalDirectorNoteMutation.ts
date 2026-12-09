import { apiClient } from "../../../state/api";
import { makeInvalidatingMutation } from "../../../state/makeInvalidatingMutation";
import { getGoalsQueryKey } from "../queries/useGoalsQuery";

/** Send the director an operator note (`POST .../director/notes`); refreshes every goal query (director view, state). */
export const useAddGoalDirectorNoteMutation = makeInvalidatingMutation(
  apiClient.goals.addGoalDirectorNote.useMutation,
  getGoalsQueryKey,
);
