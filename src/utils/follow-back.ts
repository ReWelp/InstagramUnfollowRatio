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
// - cursor present and has_more !== false (even if users is empty — Instagram can return
//   an empty intermediate page with a valid next_max_id) => "continue"
// - otherwise => "complete" (empty page without cursor, or real last page with no cursor / has_more === false)
export function classifyFollowersPage(
  page: FollowersPageShape,
  _isFirstPage: boolean,
): FollowersPageAction {
  const hasCursor = Boolean(page.next_max_id);

  if (page.has_more === true && !hasCursor) {
    return "retry_incomplete";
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

// Parses a follower count from an Instagram profile og:description meta string
// (e.g. "623 Followers, 540 Following, 12 Posts - ..."). Returns null if not found.
export function parseFollowerCountFromOgDescription(content: string | null | undefined): number | null {
  if (!content) {
    return null;
  }
  const match = content.match(/\b([\d.,]+)\s*([KMB])?\s+Followers\b/i);
  if (!match) {
    return null;
  }
  const suffix = (match[2] ?? "").toUpperCase();
  const normalized = suffix ? match[1].replace(/,/g, "") : match[1].replace(/,/g, "").replace(/\./g, "");
  const num = Number.parseFloat(normalized);
  if (!Number.isFinite(num) || num < 0) {
    return null;
  }
  const multiplier = suffix === "B" ? 1_000_000_000 : suffix === "M" ? 1_000_000 : suffix === "K" ? 1_000 : 1;
  return Math.round(num * multiplier);
}
