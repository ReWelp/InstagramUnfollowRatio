import React, { ChangeEvent, useEffect, useState } from "react";
import { render } from "react-dom";
import "./styles.scss";

import { Typename, UserNode } from "./model/user";
import { Toast } from "./components/Toast";
import { UserCheckIcon } from "./components/icons/UserCheckIcon";
import { UserUncheckIcon } from "./components/icons/UserUncheckIcon";
import { CancelRequests } from "./components/CancelRequests";
import { CancelRequest } from "./model/cancel-request";
import {
  DEFAULT_TIME_BETWEEN_SEARCH_CYCLES,
  DEFAULT_TIME_BETWEEN_UNFOLLOWS,
  DEFAULT_TIME_TO_WAIT_AFTER_FIVE_SEARCH_CYCLES,
  DEFAULT_TIME_TO_WAIT_AFTER_FIVE_UNFOLLOWS,
  DEFAULT_USERS_PER_SEARCH_CYCLE,
  BLOCKED_COOLDOWN_MS,
  FOLLOWERS_PAGE_SAFETY_LIMIT,
  FOLLOWING_PAGE_SAFETY_LIMIT,
  CHECKS_BEFORE_LONG_SLEEP,
  INSTAGRAM_HOSTNAME,
  RATE_LIMIT_COOLDOWN_SECONDS,
} from "./constants/constants";
import {
  addFollowerToIndex,
  assertUnreachable,
  createFollowerIndex,
  deduplicateUsersById,
  extractUserIdentities,
  fetchFriendshipsPage,
  FriendshipsListKind,
  FriendshipsPage,
  getCookie,
  getCurrentPageUnfollowers,
  getUsersForDisplay,
  InstagramApiError,
  instagramApiHeaders,
  RawFriendshipUser,
  rawFriendshipUserToUserNode,
  rememberWwwClaim,
  sleep,
  unfollowUser,
} from "./utils/utils";
import {
  classifyFollowersPage,
  computeNonFollowers,
  isFollowerCountPlausible,
} from "./utils/follow-back";
import { NotSearching } from "./components/NotSearching";
import { State } from "./model/state";
import { Searching } from "./components/Searching";
import { Toolbar } from "./components/Toolbar";
import { Unfollowing } from "./components/Unfollowing";
import { Timings } from "./model/timings";
import { getBlockedUntil, loadCachedScanResults, loadTimings, loadWhitelist, saveCachedScanResults, saveTimings, saveWhitelist, setBlockedUntil } from "./utils/whitelist-manager";
import { getInitialLanguage, Language, saveLanguage, t } from "./utils/i18n";
import { applyCustomFilters, CustomScanFilter, DEFAULT_CUSTOM_SCAN_FILTER } from "./ratio";
import { getRecentFollows } from "./utils/follow-history-manager";
import { getUnfollowCandidates, UnfollowCandidate } from "./utils/auto-unfollow-logic";
import { installFollowTracker, onFollowHistoryChange } from "./utils/follow-tracker";
import { enrichFollowHistoryWithPosts } from "./utils/post-checker";
import {
  syncFollowHistoryFromFollowingList,
  trackFollowNow,
  getFollowEntryForUser,
} from "./utils/follow-date-sync";
import { fetchUserRatioCounts, RatioEnrichmentResult, needsRatioRefresh } from "./utils/ratio-fetcher";
import { getRatioCacheEntry, pruneRatioCache } from "./utils/ratio-cache";
import { recordScriptRun, recordScanPage, sessionJitter, getSessionStats } from "./utils/session-guard";

// Prune stale ratio cache entries once per page load.
pruneRatioCache();

function recalculateUnfollowCandidates(results: readonly UserNode[]): readonly UnfollowCandidate[] {
  const recentFollows = getRecentFollows(96);
  return getUnfollowCandidates(results, recentFollows);
}

function preloadCachedRatio(node: UserNode): UserNode {
  const cachedRatio = getRatioCacheEntry(node.id);
  if (!cachedRatio) {
    return node;
  }
  return {
    ...node,
    follower_count: node.follower_count ?? cachedRatio.follower_count,
    following_count: node.following_count ?? cachedRatio.following_count,
    ratio_last_fetched: node.ratio_last_fetched ?? cachedRatio.fetched_at,
  };
}

const LOCAL_PREVIEW_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const isLocalPreview = LOCAL_PREVIEW_HOSTS.has(location.hostname);

const _avatarUrl = (seed: string): string =>
  `https://api.dicebear.com/9.x/initials/svg?seed=${encodeURIComponent(seed)}&backgroundColor=0f172a,1f2937,312e81&fontFamily=Verdana`;

const _createPreviewUser = (
  id: string,
  username: string,
  fullName: string,
  options: { readonly isPrivate?: boolean; readonly isVerified?: boolean; readonly followsViewer?: boolean } = {},
): UserNode => ({
  id,
  username,
  full_name: fullName,
  profile_pic_url: _avatarUrl(username),
  is_private: options.isPrivate ?? false,
  is_verified: options.isVerified ?? false,
  followed_by_viewer: true,
  follows_viewer: options.followsViewer ?? false,
  requested_by_viewer: false,
  reel: {
    id,
    expiring_at: 0,
    has_pride_media: false,
    latest_reel_media: 0,
    seen: null,
    owner: {
      __typename: Typename.GraphUser,
      id,
      profile_pic_url: _avatarUrl(username),
      username,
    },
  },
});

const _getPreviewUsers = (): readonly UserNode[] => [
  _createPreviewUser("1", "alina.frames", "Alina Moreno", { isVerified: true }),
  _createPreviewUser("2", "brassandbone", "Theo Walsh", { isPrivate: true }),
  _createPreviewUser("3", "citrus.archive", "Mara Kim", { followsViewer: true }),
  _createPreviewUser("4", "dawnledger", "Jon Bell", { isPrivate: true }),
  _createPreviewUser("5", "elias.market", "Elias Noor", { isVerified: true }),
  _createPreviewUser("6", "fieldnotes.studio", "Nadia Reyes"),
  _createPreviewUser("7", "glint.supply", "Remy Park", { followsViewer: true }),
  _createPreviewUser("8", "harbor.sequence", "Ivy Chen", { isPrivate: true }),
  _createPreviewUser("9", "inkline.daily", "Sofia Grant"),
  _createPreviewUser("10", "juniper.signal", "Cal Reed", { isVerified: true }),
  _createPreviewUser("11", "keystone.labs", "Mina Torres"),
  _createPreviewUser("12", "lowlight.club", "Owen Voss", { isPrivate: true }),
];



function App() {
  const [state, setState] = useState<State>({
    ...(
      isLocalPreview && new URLSearchParams(location.search).get("preview") === "scanning"
        ? {
          status: "scanning",
          page: 1,
          searchTerm: "",
          currentTab: "non_whitelisted",
          percentage: 100,
          results: _getPreviewUsers(),
          selectedResults: _getPreviewUsers().slice(0, 3),
          whitelistedResults: _getPreviewUsers().slice(10, 12),
          filter: {
            showVerified: true,
            showPrivate: true,
            showWithOutProfilePicture: true,
          },
        } as State
        : { status: "initial" as const }
    ),
  });

  const [toast, setToast] = useState<{ readonly show: false } | { readonly show: true; readonly text: string }>({
    show: false,
  });

  const [timings, setTimings] = useState<Timings>(() => {
    const storedTimings = loadTimings();
    return {
      timeBetweenSearchCycles: storedTimings?.timeBetweenSearchCycles ?? DEFAULT_TIME_BETWEEN_SEARCH_CYCLES,
      timeToWaitAfterFiveSearchCycles: storedTimings?.timeToWaitAfterFiveSearchCycles ?? DEFAULT_TIME_TO_WAIT_AFTER_FIVE_SEARCH_CYCLES,
      timeBetweenUnfollows: storedTimings?.timeBetweenUnfollows ?? DEFAULT_TIME_BETWEEN_UNFOLLOWS,
      timeToWaitAfterFiveUnfollows: storedTimings?.timeToWaitAfterFiveUnfollows ?? DEFAULT_TIME_TO_WAIT_AFTER_FIVE_UNFOLLOWS,
      usersPerSearchCycle: storedTimings?.usersPerSearchCycle ?? DEFAULT_USERS_PER_SEARCH_CYCLE,
    };
  });

  // Save timings whenever they change
  useEffect(() => {
    saveTimings(timings);
  }, [timings]);

  const [cachedScan, setCachedScan] = useState<{ readonly results: readonly UserNode[]; readonly timestamp: number } | null>(() =>
    loadCachedScanResults(),
  );

  const [lang, setLang] = useState<Language>(() => getInitialLanguage());
  const [unfollowCandidates, setUnfollowCandidates] = useState<readonly UnfollowCandidate[]>([]);
  const [followHistoryVersion, setFollowHistoryVersion] = useState(0);
  const [customFilter, setCustomFilter] = useState<CustomScanFilter>(DEFAULT_CUSTOM_SCAN_FILTER);

  // The scan / unfollow effects run for minutes and only re-run on status
  // changes, so they read language and timings through refs to pick up
  // changes the user makes while they are running.
  const langRef = React.useRef(lang);
  langRef.current = lang;
  const timingsRef = React.useRef(timings);
  timingsRef.current = timings;
  const scanResultsRef = React.useRef<readonly UserNode[]>([]);
  scanResultsRef.current = state.status === "scanning" ? state.results : [];
  const scanCompletedLiveRef = React.useRef(false);
  const ratioEnrichingRef = React.useRef(false);
  const followSyncingRef = React.useRef(false);
  const manualOpGenRef = React.useRef(0);

  // Cancel any in-flight manual ratio/sync operations on status transition or unmount,
  // and reset custom filters when returning to the initial screen (e.g. via logo click).
  useEffect(() => {
    if (state.status !== "scanning") {
      manualOpGenRef.current += 1;
    }
    if (state.status === "initial") {
      setCustomFilter(DEFAULT_CUSTOM_SCAN_FILTER);
    }
    return () => {
      if (state.status === "scanning") {
        manualOpGenRef.current += 1;
      }
    };
  }, [state.status]);

  // Track follows/unfollows made on Instagram while this script runs.
  useEffect(() => {
    installFollowTracker();
    return onFollowHistoryChange(() => {
      setFollowHistoryVersion(prev => prev + 1);
      if (scanResultsRef.current.length > 0) {
        setUnfollowCandidates(recalculateUnfollowCandidates(scanResultsRef.current));
      }
    });
  }, []);

  // Recompute auto-unfollow candidates whenever scan results or follow history change.
  const scanResultsForCandidates = state.status === "scanning" ? state.results : null;
  useEffect(() => {
    if (!scanResultsForCandidates || scanResultsForCandidates.length === 0) {
      setUnfollowCandidates([]);
      return;
    }
    setUnfollowCandidates(recalculateUnfollowCandidates(scanResultsForCandidates));
  }, [scanResultsForCandidates, followHistoryVersion]);

  const [scanningPaused, setScanningPaused] = useState(false);
  const scanningPausedRef = React.useRef(false);

  const pauseScan = () => {
    setScanningPaused(prev => {
      const next = !prev;
      scanningPausedRef.current = next;
      return next;
    });
  };

  const handleLanguageChange = (newLang: Language) => {
    setLang(newLang);
    saveLanguage(newLang);
  };


  let isActiveProcess: boolean;
  switch (state.status) {
    case "initial":
      isActiveProcess = false;
      break;
    case "scanning":
      isActiveProcess = Boolean(state.isScanningActive);
      break;
    case "unfollowing":
      isActiveProcess = !state.aborted && state.percentage < 100;
      break;
    case "cancelling":
      isActiveProcess = false; // CancelRequests manages its own active-process / beforeunload guard
      break;
    default:
      assertUnreachable(state);
  }

  // Pending Requests: a parsed pending_follow_requests.json moves the app into the cancelling state.
  const onLoadRequests = (requests: readonly CancelRequest[]) => {
    setState({ status: "cancelling", requests });
  };

  const onLoadCached = () => {
    // Re-read instead of trusting the mount-time snapshot: the account may have
    // been switched in another tab, and the cache is scoped per account.
    const cached = loadCachedScanResults();
    setCachedScan(cached);
    if (!cached || cached.results.length === 0) {
      return;
    }
    scanCompletedLiveRef.current = false;
    manualOpGenRef.current += 1;
    setCustomFilter(DEFAULT_CUSTOM_SCAN_FILTER);
    const whitelistedResults = loadWhitelist();
    setState({
      status: "scanning",
      page: 1,
      searchTerm: "",
      currentTab: "non_whitelisted",
      percentage: 100,
      isScanningActive: false,
      results: cached.results.map(preloadCachedRatio),
      selectedResults: [],
      whitelistedResults,
      filter: {
        showVerified: true,
        showPrivate: true,
        showWithOutProfilePicture: true,
      },
    });
    setToast({
      show: true,
      text: t(lang, "loadedFromCache", cached.results.length),
    });
  };

  const onScan = async () => {
    if (state.status !== "initial") {
      return;
    }
    if (isLocalPreview) {
      manualOpGenRef.current += 1;
      setCustomFilter(DEFAULT_CUSTOM_SCAN_FILTER);
      const previewUsers = _getPreviewUsers();
      setState({
        status: "scanning",
        page: 1,
        searchTerm: "",
        currentTab: "non_whitelisted",
        percentage: 100,
        isScanningActive: false,
        results: previewUsers,
        selectedResults: previewUsers.slice(0, 3),
        whitelistedResults: previewUsers.slice(10, 12),
        filter: {
          showVerified: true,
          showPrivate: true,
          showWithOutProfilePicture: true,
        },
      });
      return;
    }
    const blockedUntil = getBlockedUntil();
    if (blockedUntil > Date.now()) {
      setToast({
        show: true,
        text: t(lang, "rateLimitPause", Math.ceil((blockedUntil - Date.now()) / 1000)),
      });
      return;
    }
    // Session guard: enforce run gap + daily limit without blocking the UI thread.
    const guardResult = recordScriptRun();
    if (!guardResult.ok) {
      setToast({ show: true, text: guardResult.warning ?? t(lang, "rateLimitPause", Math.ceil(guardResult.extraDelayMs / 1000)) });
      return;
    }
    if (guardResult.warning) {
      setToast({ show: true, text: guardResult.warning });
      await sleep(3000);
    }
    const stats = getSessionStats();
    if (stats.runCount > 1) {
      setToast({
        show: true,
        text: `📊 Today: ${stats.runCount} runs · ${stats.scanPages} pages · ${stats.ratioFetches} ratio fetches`,
      });
      await sleep(2500);
    }
    scanCompletedLiveRef.current = false;
    manualOpGenRef.current += 1;
    setCustomFilter(DEFAULT_CUSTOM_SCAN_FILTER);
    const whitelistedResults = loadWhitelist();
    setState({
      status: "scanning",
      page: 1,
      searchTerm: "",
      currentTab: "non_whitelisted",
      percentage: 0,
      isScanningActive: true,
      results: [],
      selectedResults: [],
      whitelistedResults,
      filter: {
        showVerified: true,
        showPrivate: true,
        showWithOutProfilePicture: true,
      },
    });
  };

  const handleScanFilter = (e: ChangeEvent<HTMLInputElement>) => {
    if (state.status !== "scanning") {
      return;
    }
    if (state.selectedResults.length > 0) {
      if (!confirm(t(lang, "filterClearConfirm"))) {
        // Force re-render. Bit of a hack but had an issue where the checkbox state was still
        // changing in the UI even even when not confirming. So updating the state fixes this
        // by synchronizing the checkboxes with the filter statuses in the state.
        setState({ ...state });
        return;
      }
    }
    setState({
      ...state,
      // Make sure to clear selected results when changing filter options. This is to avoid having
      // users selected in the unfollow queue but not visible in the UI, which would be confusing.
      selectedResults: [],
      filter: {
        ...state.filter,
        [e.currentTarget.name]: e.currentTarget.checked,
      },
    });
  };

  const handleUnfollowFilter = (e: ChangeEvent<HTMLInputElement>) => {
    if (state.status !== "unfollowing") {
      return;
    }
    setState({
      ...state,
      filter: {
        ...state.filter,
        [e.currentTarget.name]: e.currentTarget.checked,
      },
    });
  };

  const toggleUser = (newStatus: boolean, user: UserNode) => {
    if (state.status !== "scanning") {
      return;
    }
    if (newStatus) {
      setState({
        ...state,
        selectedResults: [...state.selectedResults, user],
      });
    } else {
      setState({
        ...state,
        selectedResults: state.selectedResults.filter(result => result.id !== user.id),
      });
    }
  };

  const handleCustomFilterChange = (next: CustomScanFilter, clearSelection = false) => {
    setCustomFilter(next);
    if (state.status === "scanning") {
      setState({
        ...state,
        page: 1,
        ...(clearSelection ? { selectedResults: [] } : {}),
      });
    }
  };

  const toggleAllUsers = (e: ChangeEvent<HTMLInputElement>) => {
    if (state.status !== "scanning") {
      return;
    }
    const autoUnfollowIds = new Set(unfollowCandidates.map(c => c.user.id));
    const displayed = applyCustomFilters(
      getUsersForDisplay(
        state.results,
        state.whitelistedResults,
        state.currentTab,
        state.searchTerm,
        state.filter,
      ),
      customFilter,
      autoUnfollowIds,
    );
    if (e.currentTarget.checked) {
      const currentIds = new Set(state.selectedResults.map(u => u.id));
      const toAdd = displayed.filter(u => !currentIds.has(u.id));
      setState({
        ...state,
        selectedResults: [...state.selectedResults, ...toAdd],
      });
    } else {
      const displayedIds = new Set(displayed.map(u => u.id));
      setState({
        ...state,
        selectedResults: state.selectedResults.filter(u => !displayedIds.has(u.id)),
      });
    }
  };

  // it will work the same as toggleAllUsers, but it will select everyone on the current page.
  const toggleCurrentePageUsers = (e: ChangeEvent<HTMLInputElement>) => {
    if (state.status !== "scanning") {
      return;
    }
    const autoUnfollowIds = new Set(unfollowCandidates.map(c => c.user.id));
    const pageUsers = getCurrentPageUnfollowers(
      applyCustomFilters(
        getUsersForDisplay(
          state.results,
          state.whitelistedResults,
          state.currentTab,
          state.searchTerm,
          state.filter,
        ),
        customFilter,
        autoUnfollowIds,
      ),
      state.page,
    );
    if (e.currentTarget.checked) {
      const currentIds = new Set(state.selectedResults.map(u => u.id));
      const toAdd = pageUsers.filter(u => !currentIds.has(u.id));
      setState({
        ...state,
        selectedResults: [...state.selectedResults, ...toAdd],
      });
    } else {
      const pageUserIds = new Set(pageUsers.map(u => u.id));
      setState({
        ...state,
        selectedResults: state.selectedResults.filter(u => !pageUserIds.has(u.id)),
      });
    }
  };

  const onWhitelistUpdate = (updatedWhitelist: readonly UserNode[]) => {
    saveWhitelist(updatedWhitelist);
    if (state.status === "scanning") {
      setState({
        ...state,
        whitelistedResults: updatedWhitelist,
      });
    }
  };

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // Prompt user if he tries to leave while in the middle of a process (searching / unfollowing / etc..)
      // This is especially good for avoiding accidental tab closing which would result in a frustrating experience.
      if (!isActiveProcess) {
        return;
      }

      // `e` Might be undefined in older browsers, so silence linter for this one.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      e = e || window.event;

      // `e` Might be undefined in older browsers, so silence linter for this one.
      // For IE and Firefox prior to version 4
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (e) {
        e.returnValue = "Changes you made may not be saved.";
      }

      // For Safari
      return "Changes you made may not be saved.";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isActiveProcess, state]);

  useEffect(() => {
    if (state.status !== "scanning" || isLocalPreview || state.percentage === 100) {
      return;
    }

    const viewerId = getCookie("ds_user_id");
    if (viewerId === null) {
      setState(prevState =>
        prevState.status === "scanning"
          ? { ...prevState, isScanningActive: false, scanIncomplete: true }
          : prevState,
      );
      setToast({ show: true, text: t(langRef.current, "scanFailedFollowing") });
      return;
    }

    const scanAccountChanged = new Error("Instagram account changed during scan");
    const checkScanAccount = () => {
      if (getCookie("ds_user_id") !== viewerId) {
        throw scanAccountChanged;
      }
    };

    // Fetches one page, retrying with backoff on rate limits / network errors.
    // `blocked` is true when retries were exhausted for such a transient error
    // (the scan should stop); false means a different, non-retryable error
    // (e.g. 404 / unavailable account), which callers may choose to skip.
    type PageResult =
      | { readonly ok: true; readonly page: FriendshipsPage }
      | { readonly ok: false; readonly blocked: boolean };

    type ViewerCountResult =
      | { readonly ok: true; readonly count: number | null }
      | { readonly ok: false; readonly blocked: boolean; readonly warning?: string };

    const fetchViewerFollowerCount = async (targetUserId: string): Promise<ViewerCountResult> => {
      const pageGuard = recordScanPage();
      if (!pageGuard.ok) {
        return {
          ok: false,
          blocked: false,
          warning: pageGuard.warning ?? t(langRef.current, "rateLimitPause", Math.ceil(pageGuard.extraDelayMs / 1000)),
        };
      }
      if (pageGuard.extraDelayMs > 0) {
        const steps = Math.ceil(pageGuard.extraDelayMs / 1000);
        for (let i = 0; i < steps; i++) {
          checkScanAccount();
          await sleep(Math.min(1000, pageGuard.extraDelayMs - i * 1000));
        }
      }

      await paceRequest();
      checkScanAccount();

      try {
        const res = await fetch(
          `https://www.instagram.com/api/v1/users/${encodeURIComponent(targetUserId)}/info/`,
          {
            credentials: "same-origin",
            headers: instagramApiHeaders(),
          },
        );
        rememberWwwClaim(res);
        const contentType = res.headers.get("content-type") || "";
        const text = await res.text().catch(() => "");
        const isThrottleOrBlock =
          res.status === 429 ||
          !/json/i.test(contentType) ||
          /feedback_required|checkpoint|login_required|rate limit|please wait/i.test(text);
        if (isThrottleOrBlock) {
          console.error("Viewer follower count check throttled/blocked:", res.status, contentType);
          setBlockedUntil(Date.now() + BLOCKED_COOLDOWN_MS);
          return { ok: false, blocked: true };
        }
        if (!res.ok) {
          return { ok: true, count: null };
        }
        let data: any;
        try {
          data = JSON.parse(text);
        } catch {
          console.error("Viewer follower count check returned invalid JSON.");
          setBlockedUntil(Date.now() + BLOCKED_COOLDOWN_MS);
          return { ok: false, blocked: true };
        }
        const user = data?.user;
        const count =
          typeof user?.follower_count === "number"
            ? user.follower_count
            : typeof user?.edge_followed_by?.count === "number"
              ? user.edge_followed_by.count
              : null;
        return {
          ok: true,
          count: count !== null && Number.isFinite(count) && count >= 0 ? count : null,
        };
      } catch (e) {
        if (e === scanAccountChanged) {
          throw e;
        }
        console.warn("Could not fetch viewer follower count:", e);
        return { ok: true, count: null };
      }
    };

    const fetchPageWithRetry = async (
      kind: FriendshipsListKind,
      maxId?: string,
      count?: number,
      isFirstPage: boolean = false,
    ): Promise<PageResult> => {
      let retries = 0;
      const maxRetries = 3;
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      while (true) {
        checkScanAccount();
        try {
          const page = await fetchFriendshipsPage(kind, maxId, count, viewerId);
          if (kind === "followers" && classifyFollowersPage(page, isFirstPage) === "retry_incomplete") {
            if (retries < maxRetries) {
              retries++;
              const waitSeconds = RATE_LIMIT_COOLDOWN_SECONDS * retries;
              for (let sec = waitSeconds; sec > 0; sec--) {
                checkScanAccount();
                setToast({
                  show: true,
                  text: t(langRef.current, "rateLimitPause", sec),
                });
                await sleep(1000);
              }
              setToast({ show: false });
              continue;
            }
            console.error(
              "Stopping followers scan early: Instagram returned an incomplete or empty page after retries.",
              {
                isFirstPage,
                hasMore: page.has_more,
                hasCursor: Boolean(page.next_max_id),
                usersCount: page.users?.length ?? 0,
              },
            );
            setBlockedUntil(Date.now() + BLOCKED_COOLDOWN_MS);
            return { ok: false, blocked: true };
          }
          return { ok: true, page };
        } catch (e: any) {
          checkScanAccount();
          const status = e?.status;
          const message = String(e?.message ?? "");
          const isRateLimitOrSoftBlock =
            (e instanceof InstagramApiError || e?.name === "InstagramApiError") &&
            (status === 429 ||
              e?.notJson === true ||
              /feedback_required|checkpoint|rate limit|please wait/i.test(message));
          const isNetworkError = e instanceof TypeError || /fetch|network/i.test(message);
          const isTransient = isRateLimitOrSoftBlock || isNetworkError;

          if (isTransient && retries < maxRetries) {
            retries++;
            const waitSeconds = isRateLimitOrSoftBlock
              ? RATE_LIMIT_COOLDOWN_SECONDS * retries
              : 5 * retries;
            for (let sec = waitSeconds; sec > 0; sec--) {
              checkScanAccount();
              setToast({
                show: true,
                text: t(langRef.current, "rateLimitPause", sec),
              });
              await sleep(1000);
            }
            setToast({ show: false });
            continue;
          }
          console.error(`${kind} request failed:`, e);
          if (isRateLimitOrSoftBlock) {
            // Remember the 429 so the next scan/unfollow does not walk straight back into it.
            setBlockedUntil(Date.now() + BLOCKED_COOLDOWN_MS);
          }
          return { ok: false, blocked: isTransient };
        }
      }
    };

    let requestsSinceLongSleep = 0;
    const paceRequest = async () => {
      // Pause scanning if user requested so.
      while (scanningPausedRef.current) {
        checkScanAccount();
        await sleep(1000);
        console.info("Scan paused");
      }

      await sleep(Math.floor(Math.random() * 700) + 300 + sessionJitter());
      await sleep(Math.floor(Math.random() * (timingsRef.current.timeBetweenSearchCycles - timingsRef.current.timeBetweenSearchCycles * 0.7)) + timingsRef.current.timeBetweenSearchCycles);

      requestsSinceLongSleep++;
      if (requestsSinceLongSleep >= CHECKS_BEFORE_LONG_SLEEP) {
        requestsSinceLongSleep = 0;
        const longSleepVar = Math.max(
          0,
          timingsRef.current.timeToWaitAfterFiveSearchCycles + (Math.random() * 10000 - 5000), // +/- 5 seconds
        );
        setToast({
          show: true,
          text: t(langRef.current, "sleepingSafety", Math.round(longSleepVar / 1000)),
        });
        await sleep(longSleepVar);
      }
      setToast({ show: false });
    };

    // Walks the viewer's own list (followers or following) page by page. `onPageUsers` is
    // awaited for each page before the next one is requested and returns
    // false to stop the walk early. Resolves true only if the whole list was
    // walked.
    const fetchList = async (
      kind: FriendshipsListKind,
      pageSafetyLimit: number,
      onPageUsers: (pageUsers: readonly RawFriendshipUser[]) => Promise<boolean>,
    ): Promise<boolean> => {
      let maxId: string | undefined;
      let pagesFetched = 0;
      let consecutiveEmptyFollowersPages = 0;
      const MAX_CONSECUTIVE_EMPTY_FOLLOWERS_PAGES = 5;

      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      while (true) {
        const isFirstPage = pagesFetched === 0;
        const result = await fetchPageWithRetry(
          kind,
          maxId,
          timingsRef.current.usersPerSearchCycle,
          isFirstPage,
        );
        checkScanAccount();
        if (!result.ok) {
          console.error(`Stopping ${kind} scan early.`);
          return false;
        }
        const page = result.page;
        const pageUsers = page.users ?? [];

        if (!(await onPageUsers(pageUsers))) {
          return false;
        }

        if (kind === "followers") {
          const action = classifyFollowersPage(page, isFirstPage);
          if (action === "complete") {
            return true;
          }
          if (action !== "continue") {
            return false;
          }
          if (pageUsers.length === 0) {
            consecutiveEmptyFollowersPages += 1;
            console.info(
              `Instagram returned an empty followers page (${consecutiveEmptyFollowersPages}/${MAX_CONSECUTIVE_EMPTY_FOLLOWERS_PAGES}) with a continuation cursor; advancing to next_max_id.`,
            );
            if (consecutiveEmptyFollowersPages >= MAX_CONSECUTIVE_EMPTY_FOLLOWERS_PAGES) {
              console.error(
                `Stopping followers scan early: ${consecutiveEmptyFollowersPages} consecutive empty pages with cursor.`,
              );
              return false;
            }
          } else {
            consecutiveEmptyFollowersPages = 0;
          }
        } else {
          const hasMore = Boolean(page.next_max_id) && page.has_more !== false;
          if (!hasMore || pageUsers.length === 0) {
            return true;
          }
        }

        pagesFetched += 1;
        if (pagesFetched >= pageSafetyLimit) {
          console.error(`Stopping ${kind} scan early: hit the safety cap of ${pageSafetyLimit} pages.`);
          return false;
        }
        if (page.next_max_id === maxId) {
          // Instagram handed back the cursor we just sent: the walk would loop forever.
          console.error(`Stopping ${kind} scan early: Instagram returned the same page cursor twice.`);
          return false;
        }
        maxId = page.next_max_id;

        const pageGuard = recordScanPage();
        if (!pageGuard.ok) {
          setToast({ show: true, text: pageGuard.warning ?? t(langRef.current, "rateLimitPause", Math.ceil(pageGuard.extraDelayMs / 1000)) });
          return false;
        }
        if (pageGuard.extraDelayMs > 0) {
          const steps = Math.ceil(pageGuard.extraDelayMs / 1000);
          for (let i = 0; i < steps; i++) {
            checkScanAccount();
            await sleep(Math.min(1000, pageGuard.extraDelayMs - i * 1000));
          }
        }

        await paceRequest();
      }
    };

    const scan = async () => {
      // Phase 1: Retrieve and index all of the viewer's followers.
      // We dual-index by ID and normalized lowercase username to guarantee zero false positives.
      const followerIndex = createFollowerIndex();
      const uniqueFollowerKeys = new Set<string>();
      let followersCount = 0;
      let followersWerePartial = false;

      const abortFollowersScan = (warningText?: string) => {
        setState(prevState =>
          prevState.status === "scanning"
            ? { ...prevState, isScanningActive: false, scanIncomplete: true }
            : prevState,
        );
        setToast({
          show: true,
          text: warningText ?? t(langRef.current, "scanFailedFollowers"),
        });
      };

      const promptContinueWithPartialFollowers = (expectedCount: number | null): boolean => {
        if (uniqueFollowerKeys.size === 0 || getBlockedUntil() > Date.now()) {
          return false;
        }
        const expectedNote = expectedCount !== null ? ` (expected ~${expectedCount})` : "";
        const shouldContinue = window.confirm(
          `Instagram stopped loading followers early with ${uniqueFollowerKeys.size} loaded${expectedNote}.\n\n` +
            `Do you want to continue scanning using ONLY these ${uniqueFollowerKeys.size} followers?\n\n` +
            `WARNING: Real followers missing from this list will show up as non-followers. ` +
            `Mass unfollow will stay disabled and this scan will NOT be saved to cache.`,
        );
        if (!shouldContinue) {
          return false;
        }
        followersWerePartial = true;
        console.warn(
          `Continuing scan with partial followers list (${uniqueFollowerKeys.size} loaded${expectedNote}).`,
        );
        return true;
      };

      const indexFollowersPage = async (pageUsers: readonly RawFriendshipUser[]): Promise<boolean> => {
        for (const user of pageUsers) {
          addFollowerToIndex(followerIndex, user);
          const { ids } = extractUserIdentities(user);
          const primaryKey = ids[0] ?? "";
          if (primaryKey) {
            uniqueFollowerKeys.add(primaryKey);
          }
          followersCount++;
        }

        const followersProgress = Math.min(49, Math.round(50 * (1 - 1 / (1 + followersCount / 150))));
        setState(prevState =>
          prevState.status === "scanning"
            ? {
                ...prevState,
                percentage: followersProgress,
                totalScanned: followersCount,
              }
            : prevState,
        );

        setToast({
          show: true,
          text: t(langRef.current, "indexingFollowersProgress", followersCount),
        });

        return true;
      };

      const followersCompleted = await fetchList(
        "followers",
        FOLLOWERS_PAGE_SAFETY_LIMIT,
        indexFollowersPage,
      );
      checkScanAccount();

      if (!followersCompleted) {
        // Default safe action is to abort. Only proceed if user explicitly confirms
        // and we are not in an active cooldown lock with non-empty followers.
        if (!promptContinueWithPartialFollowers(null)) {
          abortFollowersScan();
          return;
        }
      } else {
        // Count sanity check (at most 1 extra request per scan; fails open only on benign unknown count).
        const viewerCountResult = await fetchViewerFollowerCount(viewerId);
        checkScanAccount();
        if (!viewerCountResult.ok) {
          abortFollowersScan(viewerCountResult.warning);
          return;
        }
        const expectedFollowerCount = viewerCountResult.count;
        if (expectedFollowerCount === null) {
          console.warn("Could not read viewer follower count; skipping count sanity check (fail open).");
        } else if (!isFollowerCountPlausible(uniqueFollowerKeys.size, expectedFollowerCount)) {
          console.error(
            `Stopping scan: indexed ${uniqueFollowerKeys.size} followers, expected ~${expectedFollowerCount}.`,
          );
          if (!promptContinueWithPartialFollowers(expectedFollowerCount)) {
            abortFollowersScan();
            return;
          }
        }
      }

      const uniqueFollowerIdEntries = Array.from(followerIndex.ids, id => ({ id }));

      // Mark Phase 1 complete at 50%
      setState(prevState =>
        prevState.status === "scanning"
          ? { ...prevState, percentage: 50 }
          : prevState,
      );

      // Phase 2: Walk the viewer's following list and classify via computeNonFollowers
      // (with upstream's lowercase username fallback to protect against mismatched ids).
      const allFollowingNodes: UserNode[] = [];
      const seenNonFollowerIds = new Set<string>();
      let checkedCount = 0;

      const checkFollowingPage = async (pageUsers: readonly RawFriendshipUser[]): Promise<boolean> => {
        const pageNodes = pageUsers.map(user => preloadCachedRatio(rawFriendshipUserToUserNode(user, false)));
        allFollowingNodes.push(...pageNodes);
        checkedCount += pageUsers.length;

        const nonFollowersBatch = computeNonFollowers(uniqueFollowerIdEntries, pageNodes).filter(
          user => !(user.username && followerIndex.usernames.has(user.username.trim().toLowerCase())),
        );
        const newNonFollowersBatch = deduplicateUsersById(nonFollowersBatch, seenNonFollowerIds);
        const followingProgress = Math.min(99, 50 + Math.round(50 * (1 - 1 / (1 + checkedCount / 150))));

        setState(prevState =>
          prevState.status === "scanning"
            ? {
                ...prevState,
                results: newNonFollowersBatch.length > 0 ? [...prevState.results, ...newNonFollowersBatch] : prevState.results,
                totalScanned: checkedCount,
                percentage: followingProgress,
              }
            : prevState,
        );

        setToast({
          show: true,
          text: t(langRef.current, "scanningFollowingProgress", checkedCount),
        });

        return true;
      };

      const followingCompleted = await fetchList(
        "following",
        FOLLOWING_PAGE_SAFETY_LIMIT,
        checkFollowingPage,
      );
      checkScanAccount();

      if (!followingCompleted && checkedCount === 0) {
        setState(prevState =>
          prevState.status === "scanning"
            ? { ...prevState, isScanningActive: false, scanIncomplete: true }
            : prevState,
        );
        setToast({
          show: true,
          text: t(langRef.current, "scanFailedFollowing"),
        });
        return;
      }

      const nonFollowers = computeNonFollowers(uniqueFollowerIdEntries, allFollowingNodes).filter(
        user => !(user.username && followerIndex.usernames.has(user.username.trim().toLowerCase())),
      );
      const scanIsComplete = !followersWerePartial && followingCompleted;

      if (scanIsComplete) {
        saveCachedScanResults(nonFollowers, viewerId);
        setCachedScan({ results: nonFollowers, timestamp: Date.now() });
      }
      scanCompletedLiveRef.current = scanIsComplete;

      setState(prevState => {
        if (prevState.status !== "scanning") {
          return prevState;
        }
        return {
          ...prevState,
          percentage: 100,
          scanIncomplete: !scanIsComplete,
          isScanningActive: false,
          results: nonFollowers,
          totalScanned: checkedCount,
        };
      });

      setToast({
        show: true,
        text: scanIsComplete
          ? t(langRef.current, "scanCompleted")
          : t(langRef.current, "partialScanInterrupted", checkedCount),
      });
    };
    scan().catch(error => {
      if (error !== scanAccountChanged) {
        // Unexpected failure: stop the scan instead of leaving the UI stuck
        // in "scanning" forever. Unfollowing stays locked (scanIncomplete).
        console.error("Scan failed unexpectedly:", error);
        setState(prevState =>
          prevState.status === "scanning"
            ? { ...prevState, isScanningActive: false, scanIncomplete: true }
            : prevState,
        );
        setToast({ show: true, text: t(langRef.current, "scanUnexpectedError") });
        return;
      }
      scanningPausedRef.current = false;
      scanCompletedLiveRef.current = false;
      setScanningPaused(false);
      setCachedScan(loadCachedScanResults());
      setUnfollowCandidates([]);
      setCustomFilter(DEFAULT_CUSTOM_SCAN_FILTER);
      setState({ status: "initial" });
      setToast({ show: true, text: t(langRef.current, "scanAccountChanged") });
    });
    // Dependency array not entirely legit, but works this way. TODO: Find a way to fix.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.status]);

  // Ratio enrichment helper: sequential small batches, 4h cache first, stops immediately on rate limit.
  const enrichWithRatioData = async (isCancelled: () => boolean): Promise<RatioEnrichmentResult> => {
    if (ratioEnrichingRef.current) {
      return { enriched: 0, failed: 0, skipped: 0, fromCache: 0, rateLimited: false };
    }
    ratioEnrichingRef.current = true;
    try {
      const usersToEnrich = scanResultsRef.current.filter(u => needsRatioRefresh(u));
      if (usersToEnrich.length === 0) {
        return { enriched: 0, failed: 0, skipped: 0, fromCache: 0, rateLimited: false };
      }

      const BATCH_SIZE = 2;
      const BASE_DELAY_MS = 2500;
      let enriched = 0;
      let fromCache = 0;
      let failed = 0;
      let rateLimited = false;

      for (let i = 0; i < usersToEnrich.length && !isCancelled(); i += BATCH_SIZE) {
        const batch = usersToEnrich.slice(i, i + BATCH_SIZE);

        for (const user of batch) {
          if (isCancelled()) break;
          try {
            const { counts, rateLimited: hitLimit, fromCache: cached } = await fetchUserRatioCounts(user.id, user.username);
            if (isCancelled()) break;

            if (counts) {
              enriched += 1;
              if (cached) fromCache += 1;
              setState(prev => {
                if (prev.status !== "scanning") return prev;
                return {
                  ...prev,
                  results: prev.results.map(u =>
                    u.id === user.id
                      ? { ...u, follower_count: counts.follower_count, following_count: counts.following_count, ratio_last_fetched: counts.fetched_at }
                      : u,
                  ),
                };
              });
              if (cached) {
                continue;
              }
            } else {
              failed += 1;
              if (hitLimit) {
                rateLimited = true;
                break;
              }
              console.warn(`Could not fetch ratio for ${user.username}`);
            }
          } catch (e) {
            failed += 1;
            console.warn(`Could not fetch ratio for ${user.username}`, e);
          }

          await sleep(300 + sessionJitter());
        }

        if (rateLimited || isCancelled()) {
          break;
        }

        if (enriched > 0 && enriched % 10 === 0) {
          setToast({ show: true, text: `Ratios: ${enriched} loaded (${fromCache} from cache)…` });
        }

        if (i + BATCH_SIZE < usersToEnrich.length) {
          await sleep(BASE_DELAY_MS + Math.random() * 1500 + sessionJitter());
        }
      }

      const remaining = scanResultsRef.current.filter(u => needsRatioRefresh(u)).length;
      return { enriched, failed, skipped: remaining, fromCache, rateLimited };
    } finally {
      ratioEnrichingRef.current = false;
    }
  };

  // Run ratio enrichment once after a completed live scan (never on cached load, preview, or incomplete scan).
  const isLiveScanComplete =
    state.status === "scanning" &&
    state.percentage === 100 &&
    !state.isScanningActive &&
    !state.scanIncomplete &&
    !isLocalPreview &&
    state.results.length > 0;

  useEffect(() => {
    if (!isLiveScanComplete || !scanCompletedLiveRef.current) {
      return;
    }
    scanCompletedLiveRef.current = false;
    let cancelled = false;

    const runPostScanRatios = async () => {
      await sleep(8000);
      if (cancelled) return;
      const missing = scanResultsRef.current.filter(u => needsRatioRefresh(u)).length;
      if (missing > 0) {
        setToast({ show: true, text: `Loading ratios for ${missing} profiles…` });
        const ratioResult = await enrichWithRatioData(() => cancelled);
        if (cancelled) return;
        if (ratioResult.rateLimited) {
          setToast({
            show: true,
            text: `⚠️ Instagram limited ratio requests (${ratioResult.enriched} ok, ${ratioResult.fromCache} from cache). Wait 15–30 min, then use Retry Ratios.`,
          });
        } else if (ratioResult.skipped > 0) {
          setToast({
            show: true,
            text: `Ratios: ${ratioResult.enriched} loaded (${ratioResult.fromCache} cached), ${ratioResult.skipped} still missing.`,
          });
        } else {
          const cacheNote = ratioResult.fromCache > 0 ? ` (${ratioResult.fromCache} from cache ⚡)` : "";
          setToast({ show: true, text: `Ratios loaded for ${ratioResult.enriched} profiles${cacheNote}.` });
        }
      } else {
        const allCached = scanResultsRef.current.filter(
          u => u.follower_count != null && u.following_count != null,
        ).length;
        if (allCached > 0) {
          setToast({ show: true, text: `⚡ All ${allCached} ratio profiles loaded from cache (no extra requests).` });
        }
      }
    };

    runPostScanRatios();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLiveScanComplete]);

  const handleBumpFollowHistory = () => {
    setFollowHistoryVersion(prev => prev + 1);
  };

  const handleSyncFollowHistory = async () => {
    if (state.status !== "scanning" || state.results.length === 0 || state.scanIncomplete) {
      return;
    }
    if (isLocalPreview) {
      setToast({ show: true, text: "Follow date sync is disabled in local preview." });
      return;
    }
    const blockedUntil = getBlockedUntil();
    if (blockedUntil > Date.now()) {
      setToast({
        show: true,
        text: t(langRef.current, "rateLimitPause", Math.ceil((blockedUntil - Date.now()) / 1000)),
      });
      return;
    }
    if (followSyncingRef.current) {
      setToast({ show: true, text: "Follow date sync is already in progress." });
      return;
    }

    followSyncingRef.current = true;
    const opGen = manualOpGenRef.current;
    const isCancelled = () => opGen !== manualOpGenRef.current;

    try {
      setToast({ show: true, text: "Syncing follow dates…" });
      const added = await syncFollowHistoryFromFollowingList(
        state.results,
        Date.now(),
        progress => {
          if (isCancelled()) return;
          setToast({
            show: true,
            text: `${progress.phase} (${progress.current}/${progress.total})`,
          });
        },
      );

      if (isCancelled()) return;

      // Do NOT prune follow history to state.results: upstream results contain only non-followers.
      const recentFollows = getRecentFollows(96);
      if (recentFollows.length > 0) {
        await enrichFollowHistoryWithPosts(recentFollows, () => {
          if (isCancelled()) return;
          setFollowHistoryVersion(prev => prev + 1);
        });
      }

      if (isCancelled()) return;

      setFollowHistoryVersion(prev => prev + 1);
      setToast({ show: true, text: `Synced ${added} follow date(s).` });
    } finally {
      followSyncingRef.current = false;
    }
  };

  const handleTrackFollow = (user: UserNode) => {
    const existing = getFollowEntryForUser(user.id);
    if (existing) {
      const ok = window.confirm(
        "Reset follow time to now?\n\nThis restarts the 24h/48h auto-unfollow timers. Ego/Aura will not apply until 24 hours after this reset.",
      );
      if (!ok) {
        return;
      }
    }
    trackFollowNow(user.id, user.username);
    setFollowHistoryVersion(prev => prev + 1);
  };

  const handleRetryRatioFetch = async () => {
    if (state.status !== "scanning" || state.results.length === 0 || state.scanIncomplete) {
      return;
    }
    if (isLocalPreview) {
      setToast({ show: true, text: "Ratio fetching is disabled in local preview." });
      return;
    }
    const blockedUntil = getBlockedUntil();
    if (blockedUntil > Date.now()) {
      setToast({
        show: true,
        text: t(langRef.current, "rateLimitPause", Math.ceil((blockedUntil - Date.now()) / 1000)),
      });
      return;
    }
    if (ratioEnrichingRef.current) {
      setToast({ show: true, text: "Ratio fetch is already in progress." });
      return;
    }
    const missing = state.results.filter(u => needsRatioRefresh(u)).length;
    if (missing === 0) {
      setToast({ show: true, text: "⚡ All profiles already have ratio data (served from cache)." });
      return;
    }
    const opGen = manualOpGenRef.current;
    const isCancelled = () => opGen !== manualOpGenRef.current;
    setToast({ show: true, text: `Retrying ratios for ${missing} profiles…` });
    const ratioResult = await enrichWithRatioData(isCancelled);
    if (isCancelled()) {
      return;
    }
    if (ratioResult.rateLimited) {
      setToast({
        show: true,
        text: `⚠️ Still rate-limited (${ratioResult.enriched} loaded, ${ratioResult.fromCache} from cache). Wait 15–30 min before retrying.`,
      });
    } else {
      const cacheNote = ratioResult.fromCache > 0 ? ` (${ratioResult.fromCache} from cache ⚡)` : "";
      setToast({
        show: true,
        text: ratioResult.skipped > 0
          ? `Loaded ${ratioResult.enriched}${cacheNote}; ${ratioResult.skipped} still missing.`
          : `Loaded ratios for ${ratioResult.enriched} profiles${cacheNote}.`,
      });
    }
  };

  useEffect(() => {
    const unfollow = async () => {
      if (state.status !== "unfollowing" || isLocalPreview) {
        return;
      }

      const blockedUntil = getBlockedUntil();
      if (blockedUntil > Date.now()) {
        setToast({
          show: true,
          text: t(langRef.current, "rateLimitPause", Math.ceil((blockedUntil - Date.now()) / 1000)),
        });
        setState(prevState => (prevState.status === "unfollowing" ? { ...prevState, aborted: "blocked" } : prevState));
        return;
      }

      const csrftoken = getCookie("csrftoken");
      if (csrftoken === null) {
        // Throwing here would be an unhandled rejection and freeze the queue UI.
        console.error("csrftoken cookie is null");
        setToast({ show: true, text: t(langRef.current, "sessionTokenMissing") });
        setState(prevState => (prevState.status === "unfollowing" ? { ...prevState, aborted: "sessionMissing" } : prevState));
        return;
      }

      let counter = 0;
      for (const user of state.selectedResults) {
        counter += 1;
        // Fix: Changed from Math.floor to Math.round to ensure progress reaches 100%
        // Math.floor would leave progress at 99% when near completion
        const percentage = Math.round((counter / state.selectedResults.length) * 100);
        try {
          const result = await unfollowUser(user, csrftoken);
          const success = result.outcome === "unfollowed";
          const isActionBlocked = result.outcome === "blocked";
          if (!success) {
            console.warn(`Unfollow for ${user.username} not confirmed: ${result.detail}`);
          }
          setState(prevState => {
            if (prevState.status !== "unfollowing") {
              return prevState;
            }
            return {
              ...prevState,
              percentage,
              unfollowLog: [
                ...prevState.unfollowLog,
                {
                  user,
                  unfollowedSuccessfully: success,
                },
              ],
            };
          });

          if (isActionBlocked) {
            setBlockedUntil(Date.now() + BLOCKED_COOLDOWN_MS);
            setToast({
              show: true,
              text: t(langRef.current, "actionBlockedWarning"),
            });
            setState(prevState => (prevState.status === "unfollowing" ? { ...prevState, aborted: "blocked" } : prevState));
            break;
          }
        } catch (e) {
          console.error(e);
          setState(prevState => {
            if (prevState.status !== "unfollowing") {
              return prevState;
            }
            return {
              ...prevState,
              percentage,
              unfollowLog: [
                ...prevState.unfollowLog,
                {
                  user,
                  unfollowedSuccessfully: false,
                },
              ],
            };
          });
        }
        // If unfollowing the last user in the list, no reason to wait.
        if (user === state.selectedResults[state.selectedResults.length - 1]) {
          break;
        }
        await sleep(Math.floor(Math.random() * (timingsRef.current.timeBetweenUnfollows * 1.2 - timingsRef.current.timeBetweenUnfollows)) + timingsRef.current.timeBetweenUnfollows);

        if (counter % 5 === 0) {
          setToast({
            show: true,
            text: t(langRef.current, "sleepingSafety", `${Math.round(timingsRef.current.timeToWaitAfterFiveUnfollows / 60000)}m`),
          });
          await sleep(timingsRef.current.timeToWaitAfterFiveUnfollows);
        }
        setToast({ show: false });
      }
    };
    unfollow();
    // Dependency array not entirely legit, but works this way. TODO: Find a way to fix.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.status]);

  let markup: React.JSX.Element;
  switch (state.status) {
    case "initial":
      markup = <NotSearching onScan={onScan} lang={lang} cachedScan={cachedScan} onLoadCached={onLoadCached} onLoadRequests={onLoadRequests}></NotSearching>;
      break;

    case "scanning": {
      markup = <Searching
        state={state}
        handleScanFilter={handleScanFilter}
        toggleUser={toggleUser}
        pauseScan={pauseScan}
        setState={setState}
        scanningPaused={scanningPaused}
        UserCheckIcon={UserCheckIcon}
        UserUncheckIcon={UserUncheckIcon}
        lang={lang}
        customFilter={customFilter}
        onCustomFilterChange={handleCustomFilterChange}
        unfollowCandidates={unfollowCandidates}
        followHistoryVersion={followHistoryVersion}
        onSyncFollowHistory={handleSyncFollowHistory}
        onTrackFollow={handleTrackFollow}
        onRetryRatioFetch={handleRetryRatioFetch}
        onBumpFollowHistory={handleBumpFollowHistory}
      ></Searching>;
      break;
    }

    case "unfollowing":
      markup = <Unfollowing
        state={state}
        handleUnfollowFilter={handleUnfollowFilter}
        lang={lang}
      ></Unfollowing>;
      break;

    case "cancelling":
      markup = <CancelRequests state={state} setState={setState} lang={lang} onLanguageChange={handleLanguageChange}></CancelRequests>;
      break;

    default:
      assertUnreachable(state);
  }

  const showScanWarning = state.status === "scanning" && state.results.length === 0;
  const autoUnfollowIds = new Set(unfollowCandidates.map(c => c.user.id));

  return (
    <main id="main" role="main" className={`iu ${showScanWarning ? "has-scan-warning" : ""}`}>
      <section className="overlay">
        <Toolbar
          state={state}
          setState={setState}
          isActiveProcess={isActiveProcess}
          toggleAllUsers={toggleAllUsers}
          toggleCurrentePageUsers={toggleCurrentePageUsers}
          setTimings={setTimings}
          currentTimings={timings}
          whitelistedUsers={state.status === "scanning" ? state.whitelistedResults : loadWhitelist()}
          onWhitelistUpdate={onWhitelistUpdate}
          lang={lang}
          onLanguageChange={handleLanguageChange}
          customFilter={customFilter}
          autoUnfollowIds={autoUnfollowIds}
        ></Toolbar>

        {markup}

        {toast.show && <Toast show={toast.show} message={toast.text} onClose={() => setToast({ show: false })} />}
      </section>
    </main>
  );
}

if (location.hostname !== INSTAGRAM_HOSTNAME && !isLocalPreview) {
  alert("Can be used only on Instagram routes");
} else {
  document.title = "InstagramUnfollowers";
  document.body.innerHTML = "";
  render(<App />, document.body);
}
