// Import-free on purpose: unit-tested directly by node:test (erasable TS only).

export interface FollowBackUser {
  readonly id: string | number;
}

export interface FollowersPageShape {
  readonly users?: readonly unknown[];
  readonly next_max_id?: string | null;
  readonly has_more?: boolean;
}

export type FollowersPageAction = "continue" | "complete" | "retry_incomplete";

// Non-followers = following minus followers, matched strictly by String(id).
// Dedupes following (first occurrence), preserves following order, does not mutate inputs.
export function computeNonFollowers<T extends FollowBackUser>(
  followers: ReadonlyArray<FollowBackUser>,
  following: ReadonlyArray<T>,
): T[] {
  const followerIds = new Set<string>();
  for (const f of followers) {
    followerIds.add(String(f.id));
  }
  const seen = new Set<string>();
  const result: T[] = [];
  for (const u of following) {
    const id = String(u.id);
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    if (!followerIds.has(id)) {
      result.push(u);
    }
  }
  return result;
}

// Strict continuation classifier for the followers walk:
// - has_more === true without a next_max_id cursor => "retry_incomplete" (H1a)
// - empty page with has_more === true => "retry_incomplete" (H1b, any page)
// - empty non-first page with has_more !== false => "retry_incomplete" (H1b, omitted has_more)
// - non-empty page with cursor and has_more !== false => "continue"
// - otherwise => "complete" (0-follower first page, or real last page with no cursor)
export function classifyFollowersPage(
  page: FollowersPageShape,
  isFirstPage: boolean,
): FollowersPageAction {
  const usersLength = page.users ? page.users.length : 0;
  const hasCursor = Boolean(page.next_max_id);

  if (page.has_more === true && !hasCursor) {
    return "retry_incomplete";
  }
  if (usersLength === 0) {
    if (page.has_more === true || (!isFirstPage && page.has_more !== false)) {
      return "retry_incomplete";
    }
    return "complete";
  }
  if (hasCursor && page.has_more !== false) {
    return "continue";
  }
  return "complete";
}

export function isFollowersWalkComplete(
  page: FollowersPageShape,
  isFirstPage: boolean,
): boolean {
  return classifyFollowersPage(page, isFirstPage) === "complete";
}

// Tolerance check comparing indexed unique followers against the profile follower count.
// Fails open (returns true) when expectedCount is unknown or invalid.
// Aborts (returns false) only when missing > maxMissingTolerance AND indexed < expected * minRatio.
export function isFollowerCountPlausible(
  indexedCount: number,
  expectedCount: number | null | undefined,
  minRatio = 0.9,
  maxMissingTolerance = 5,
): boolean {
  if (
    expectedCount === null ||
    expectedCount === undefined ||
    !Number.isFinite(expectedCount) ||
    expectedCount <= 0
  ) {
    return true;
  }
  const missing = expectedCount - indexedCount;
  if (missing <= maxMissingTolerance) {
    return true;
  }
  return indexedCount >= expectedCount * minRatio;
}
