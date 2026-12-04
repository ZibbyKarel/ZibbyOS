const isViewer = (viewer: string | undefined, login: string | undefined) =>
  !!viewer && !!login && viewer.toLowerCase() === login.toLowerCase();

export interface ConversationCommentLike {
  author: { login: string; __typename?: string } | null;
  createdAt: string;
  isMinimized?: boolean;
}

/**
 * The PR conversation comments waiting on `viewer`: not theirs, not a bot, not minimized and
 * newer than their own last comment (none → all count).
 * ponytail: only the last 100 comments are read and this is a heuristic — GitHub has no
 * resolved state for them. Upgrade = cursor pagination.
 */
export function awaitingConversationComments<T extends ConversationCommentLike>(
  viewer: string | undefined,
  comments: T[],
): T[] {
  const lastOwn = Math.max(
    0,
    ...comments
      .filter((c) => isViewer(viewer, c.author?.login))
      .map((c) => Date.parse(c.createdAt)),
  );
  return comments.filter(
    (c) =>
      !isViewer(viewer, c.author?.login) &&
      c.author?.__typename !== "Bot" &&
      !c.isMinimized &&
      Date.parse(c.createdAt) > lastOwn,
  );
}
