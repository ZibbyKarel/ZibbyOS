import { apiClient } from "../../../state/api";
import { makeInvalidatingMutation } from "../../../state/makeInvalidatingMutation";
import { getGoalsQueryKey } from "../queries/useGoalsQuery";

/** The operator's verdict on an `operator` criterion (`POST .../director/criteria/:id/verdict`); refreshes every goal query (the instance may now be done). */
export const useSetGoalCriterionVerdictMutation = makeInvalidatingMutation(
  apiClient.goals.setGoalCriterionVerdict.useMutation,
  getGoalsQueryKey,
);
