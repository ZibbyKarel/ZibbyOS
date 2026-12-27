import { Suspense } from "react";
import { BoardScreen } from "../../../../features/roadmap/screens/BoardScreen";

export default function BoardPage() {
  // `useSearchParams` (the `?project=` filter) needs a Suspense boundary.
  return (
    <Suspense>
      <BoardScreen />
    </Suspense>
  );
}
