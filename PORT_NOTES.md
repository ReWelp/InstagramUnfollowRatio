# PORT_NOTES (core-port)

Base commit before port: `12559d3` (use `git show 12559d3:<path>` to recover any old file).
Upstream files copied verbatim (content-identical, line endings per autocrlf): package.json, webpack.config.js, README.md, src/main.tsx, src/styles.scss, components/{NotSearching,Searching,SettingMenu,Toast,Toolbar,Unfollowing,WhitelistManager}.tsx, icons/SettingIcon.tsx, constants/constants.ts, model/{scanning-filter,state,timings,user}.ts, styles/{main,_ux_improvements}.scss, utils/{utils,whitelist-manager}.ts.
Not copied: `.gitignore` (upstream ignores `dist/`; user commits dist), `public/index.html` (coordinator regenerates via `npm run build`), package-lock.json (unchanged unless npm install touched it).
Kept (user-only, untouched): ratio-cache, ratio-fetcher, session-guard, src/ratio.ts, RatioBadge.tsx, auto-unfollow-logic, follow-*, post-checker, model/{activity-log,auto-unfollow-settings,follow-history,session-stats}.

## Deviation from upstream
- `src/model/user.ts`: added OPTIONAL `follower_count`, `following_count`, `ratio_last_fetched` to `UserNode` so custom modules still compile.

## User's custom bits REMOVED / overwritten (features must re-apply; see old files via `git show 12559d3:...`)
**src/main.tsx** (old): imports/wiring for follow-history-manager (getRecentFollows), auto-unfollow-logic (getUnfollowCandidates), follow-tracker (installFollowTracker/onFollowHistoryChange), post-checker (enrichFollowHistoryWithPosts), ratio-fetcher (fetchUserRatioCounts, needsRatioRefresh), ratio-cache (getRatioCacheEntry, pruneRatioCache), session-guard/session-stats (recordScan..., daily "Today: runs/pages/ratio fetches" toast); `enrichWithRatioData` (batched ratio fetch + 15 min pause on rate limit); ratio preload from cache while mapping nodes; post-scan "Loading ratios for N profiles" toasts; `handleRetryRatioFetch`; `onRetryRatioFetch` prop to Searching; unfollowCandidates/followHistoryVersion state; filter defaults `showBadRatioOnly:false, badRatioThreshold:1.0`; reset-follow-time handler. Old scan used GraphQL edge_follow + follows_viewer; upstream now scans followers+following via /api/v1/friendships.
**src/model/state.ts**: ScanningState lost `unfollowCandidates: UnfollowCandidate[]`, `followHistoryVersion: number`; gained `scanIncomplete`, `isScanningActive`, `totalScanned`; UnfollowingState gained `aborted`; new CancellingState.
**src/model/scanning-filter.ts**: lost `showBadRatioOnly`, `badRatioThreshold`, `showAutoUnfollowOnly` (and showNonFollowers/showFollowers, which upstream also dropped).
**src/model/timings.ts**: gained `usersPerSearchCycle?`.
**src/model/user.ts**: `UserNode.reel` now optional; `User/UserEdge/PageInfo` removed; Owner lost edge_followed_by/edge_follow counts (ratio-from-reel).
**src/utils/utils.ts**: old `import hasBadRatio from ../ratio` and the bad-ratio filter in `getUsersForDisplay` (`filter.showBadRatioOnly && !hasBadRatio(follower_count, following_count, badRatioThreshold)`). Also old GraphQL-era fetch helpers replaced.
**src/components/Searching.tsx** (old): imports RatioBadge, hasBadRatio, follow-history-manager (addTestFollowEntry, cleanupOldFollows, export/importFollowHistory), getUnfollowReasonBadge, FOLLOW_HISTORY_STORAGE_KEY; prop `onRetryRatioFetch`; "Ratio Filter" section (Bad Ratio Only checkbox + threshold slider/presets); Auto-Unfollow section (Auto-Unfollow Only, hint, "Select Auto-Unfollow", "Retry Ratios", "Bad Ratio" select button); follow-history export/import/reset UI with confirm dialogs; "Auto-Unfollow: N" candidate badge; per-row `<RatioBadge>` and `unfollow-reason-badge`. Old additive select/deselect in `toggleAllUsers`/`toggleCurrentPageUsers` (commit 12559d3) lived in Searching/main — re-check upstream behaviour.
**src/components/{Toolbar,SettingMenu,Unfollowing,WhitelistManager,Toast,NotSearching}.tsx**: any user edits in 12559d3 overwritten — diff `git diff 12559d3 HEAD -- <file>`.
**src/styles/{main,_ux_improvements}.scss**: lost `.ratio-pulse` keyframes, `.auto-unfollow-section/.auto-unfollow-hint`, `.unfollow-badge`, `.unfollow-reason-badge` styles.
**src/utils/whitelist-manager.ts**: user's version replaced (check additive-select/whitelist edits via git diff).
**constants.ts**: nothing user-specific known; check `git diff 12559d3 HEAD -- src/constants` for removed keys.

## Upstream facts (differs from coordinator's summary)
- Unfollow endpoint in upstream utils.ts:361 IS `POST /api/v1/friendships/destroy/<id>/`. (constants.ts still keeps INSTAGRAM_UNFOLLOW_DOC_ID leftover, unused.)
- Headers X-ASBD-ID 359341, X-IG-WWW-Claim, X-Web-Session-ID: utils.ts ~L184-222.
- Throttle retry: main.tsx fetchPageWithRetry, 30*n s (30/60/90), max 3, then setBlockedUntil 10 min. Network errors: 5*n s. There is NO dedicated `online/offline` event handling and no cursor-resume in upstream; "resume" = persisted LAST_SCAN_RESULTS/TIMESTAMP keys (constants) and cooldown persisted via BLOCKED_UNTIL.
- Upstream follow-back: dual index by id + lowercase username (createFollowerIndex/addFollowerToIndex/isUserInFollowerIndex); aborts scan if followers list incomplete. Upstream main.tsx already treats incomplete followers as fatal.

## Suspicious code (for @fixer, not changed)
- main.tsx `rawFriendshipUserToUserNode(user, false)` hardcodes follows_viewer=false (fine for non-followers list but wrong if reused elsewhere).
- Followers index keyed by lowercase username as fallback: a renamed user could mismatch; check createFollowerIndex in utils.ts.
- `fetchList` stops (returns false) on same cursor twice/page cap; following-list truncation is not flagged as incomplete (only a `console.error`) — check whether Phase 2 result is marked complete.
- `pageUsers.length === 0` ends the walk as "complete" even if has_more true.
- Old workspace main.tsx still available at `git show 12559d3:src/main.tsx` for the old logic.
