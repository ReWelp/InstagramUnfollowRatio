import React, { useRef } from "react";
import { assertUnreachable, getCurrentPageUnfollowers, getMaxPage, getUsersForDisplay, isWithoutProfilePicture } from "../utils/utils";
import { State } from "../model/state";
import { UserNode } from "../model/user";
import { saveWhitelist } from "../utils/whitelist-manager";
import { Language, t } from "../utils/i18n";
import { applyCustomFilters, CustomScanFilter, hasBadRatio } from "../ratio";
import { RatioBadge } from "./RatioBadge";
import { UnfollowCandidate, getUnfollowReasonBadge } from "../utils/auto-unfollow-logic";
import { cleanupOldFollows, exportFollowHistory, importFollowHistory } from "../utils/follow-history-manager";
import { getFollowEntryForUser } from "../utils/follow-date-sync";
import { FOLLOW_HISTORY_STORAGE_KEY, FollowHistoryEntry } from "../model/follow-history";

function formatFollowAge(entry: FollowHistoryEntry): string {
  const hours = (Date.now() - entry.followedAt) / (1000 * 60 * 60);
  if (hours < 1) {
    return `${Math.max(1, Math.round(hours * 60))}m`;
  }
  if (hours < 48) {
    return `${Math.round(hours)}h`;
  }
  return `${Math.round(hours / 24)}d`;
}

export interface SearchingProps {
  state: State;
  setState: (state: State | ((prevState: State) => State)) => void;
  scanningPaused: boolean;
  pauseScan: () => void;
  handleScanFilter: (e: React.ChangeEvent<HTMLInputElement>) => void;
  toggleUser: (checked: boolean, user: UserNode) => void;
  UserCheckIcon: React.FC;
  UserUncheckIcon: React.FC;
  lang: Language;
  customFilter: CustomScanFilter;
  onCustomFilterChange: (next: CustomScanFilter, clearSelection?: boolean) => void;
  unfollowCandidates: readonly UnfollowCandidate[];
  followHistoryVersion: number;
  onSyncFollowHistory: () => void;
  onTrackFollow: (user: UserNode) => void;
  onRetryRatioFetch: () => void;
  onBumpFollowHistory: () => void;
}

export const Searching = ({
  state,
  setState,
  scanningPaused,
  pauseScan,
  handleScanFilter,
  toggleUser,
  UserCheckIcon,
  UserUncheckIcon,
  lang,
  customFilter,
  onCustomFilterChange,
  unfollowCandidates,
  followHistoryVersion,
  onSyncFollowHistory,
  onTrackFollow,
  onRetryRatioFetch,
  onBumpFollowHistory,
}: SearchingProps) => {
  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  if (state.status !== "scanning") {
    return null;
  }

  // Referenced so follow-history mutations trigger fresh reads of follow entries.
  void followHistoryVersion;

  const autoUnfollowIds = new Set(unfollowCandidates.map(c => c.user.id));
  const usersForDisplay = applyCustomFilters(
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
  let currentLetter = "";

  const onNewLetter = (firstLetter: string) => {
    currentLetter = firstLetter;
    return <div className="alphabet-character">{currentLetter}</div>;
  };

  const handleSelectedWhitelistAction = () => {
    if (state.selectedResults.length === 0) {
      return;
    }

    let whitelistedResults: readonly UserNode[] = [];

    switch (state.currentTab) {
      case "non_whitelisted": {
        const existingIds = new Set(state.whitelistedResults.map(user => user.id));
        const usersToAdd = state.selectedResults.filter(user => !existingIds.has(user.id));
        whitelistedResults = [...state.whitelistedResults, ...usersToAdd];
        break;
      }

      case "whitelisted": {
        const selectedIds = new Set(state.selectedResults.map(user => user.id));
        whitelistedResults = state.whitelistedResults.filter(user => !selectedIds.has(user.id));
        break;
      }

      default:
        assertUnreachable(state.currentTab);
    }

    saveWhitelist(whitelistedResults);
    setState({
      ...state,
      whitelistedResults,
      selectedResults: [],
    });
  };

  return (
    <section className="workspace-layout">
      <aside className="app-sidebar">
        <div className="sidebar-content">
          <div className="panel-heading">
            <span>{t(lang, "scanner")}</span>
            <strong>{state.percentage}%</strong>
          </div>
          <menu className="sidebar-filters-grid">
            <p>{t(lang, "filters")}</p>
            <label className="badge m-small">
              <input
                type="checkbox"
                name="showVerified"
                checked={state.filter.showVerified}
                onChange={handleScanFilter}
              />
              &nbsp;{t(lang, "verified")}
            </label>
            <label className="badge m-small">
              <input
                type="checkbox"
                name="showPrivate"
                checked={state.filter.showPrivate}
                onChange={handleScanFilter}
              />
              &nbsp;{t(lang, "private")}
            </label>
            <label className="badge m-small">
              <input
                type="checkbox"
                name="showWithOutProfilePicture"
                checked={state.filter.showWithOutProfilePicture}
                onChange={handleScanFilter}
              />
              &nbsp;{t(lang, "noPic")}
            </label>
          </menu>

          {/* Ratio Filter Section */}
          <div style={{ padding: "8px 0" }}>
            <div style={{
              border: "none",
              borderTop: "1px solid rgba(255,255,255,0.1)",
              margin: "8px 0",
            }} />

            <label className="badge m-small" style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={customFilter.showBadRatioOnly}
                onChange={(e) => {
                  const checked = e.currentTarget.checked;
                  if (state.selectedResults.length > 0 && !confirm(t(lang, "filterClearConfirm"))) {
                    // Force re-render so the controlled checkbox resyncs after cancelling confirm.
                    setState({ ...state });
                    return;
                  }
                  onCustomFilterChange({ ...customFilter, showBadRatioOnly: checked }, true);
                }}
              />
              🔴 Bad Ratio Only
            </label>

            {customFilter.showBadRatioOnly && (
              <div
                style={{
                  padding: "8px 10px",
                  background: "rgba(255,59,48,0.08)",
                  border: "1px solid rgba(255,59,48,0.2)",
                  borderRadius: 8,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  marginTop: 8,
                }}
              >
                <span style={{ fontSize: "0.78rem", color: "rgba(255,255,255,0.6)" }}>
                  Flag if <strong style={{ color: "#fff" }}>Followers ÷ Following</strong> is below:
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <input
                    type="range"
                    min={0.1}
                    max={3}
                    step={0.1}
                    value={customFilter.badRatioThreshold}
                    onChange={(e) => {
                      onCustomFilterChange(
                        { ...customFilter, badRatioThreshold: parseFloat(e.currentTarget.value) },
                        false,
                      );
                    }}
                    style={{ flex: 1, accentColor: "#ff3b30" }}
                  />
                  <span
                    style={{
                      minWidth: 36,
                      textAlign: "center",
                      fontWeight: 700,
                      color: "#ff3b30",
                      fontSize: "0.9rem",
                    }}
                  >
                    {customFilter.badRatioThreshold.toFixed(1)}
                  </span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 2 }}>
                  <span style={{
                    fontSize: "0.7rem",
                    padding: "2px 6px",
                    borderRadius: 10,
                    background: customFilter.badRatioThreshold > 0.3 ? "#ff3b3022" : "rgba(255,255,255,0.04)",
                    border: `1px solid ${customFilter.badRatioThreshold > 0.3 ? "#ff3b30" : "rgba(255,255,255,0.1)"}`,
                    color: customFilter.badRatioThreshold > 0.3 ? "#ff3b30" : "rgba(255,255,255,0.35)",
                  }}>
                    Very Bad (&lt; 0.3)
                  </span>
                  <span style={{
                    fontSize: "0.7rem",
                    padding: "2px 6px",
                    borderRadius: 10,
                    background: customFilter.badRatioThreshold > 0.3 && customFilter.badRatioThreshold <= 1.0 ? "#ff9f0a22" : "rgba(255,255,255,0.04)",
                    border: `1px solid ${customFilter.badRatioThreshold > 0.3 && customFilter.badRatioThreshold <= 1.0 ? "#ff9f0a" : "rgba(255,255,255,0.1)"}`,
                    color: customFilter.badRatioThreshold > 0.3 && customFilter.badRatioThreshold <= 1.0 ? "#ff9f0a" : "rgba(255,255,255,0.35)",
                  }}>
                    Bad (0.3–1.0)
                  </span>
                  <span style={{
                    fontSize: "0.7rem",
                    padding: "2px 6px",
                    borderRadius: 10,
                    background: customFilter.badRatioThreshold > 1.0 ? "#ffd60a22" : "rgba(255,255,255,0.04)",
                    border: `1px solid ${customFilter.badRatioThreshold > 1.0 ? "#ffd60a" : "rgba(255,255,255,0.1)"}`,
                    color: customFilter.badRatioThreshold > 1.0 ? "#ffd60a" : "rgba(255,255,255,0.35)",
                  }}>
                    Okay (&lt; 2.0)
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="auto-unfollow-section">
            <div style={{
              border: "none",
              borderTop: "1px solid rgba(255,255,255,0.1)",
              margin: "8px 0",
            }} />
            <label className="badge m-small" style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={customFilter.showAutoUnfollowOnly}
                onChange={(e) => {
                  const checked = e.currentTarget.checked;
                  if (state.selectedResults.length > 0 && !confirm(t(lang, "filterClearConfirm"))) {
                    // Force re-render so the controlled checkbox resyncs after cancelling confirm.
                    setState({ ...state });
                    return;
                  }
                  onCustomFilterChange({ ...customFilter, showAutoUnfollowOnly: checked }, true);
                }}
              />
              🔴 Auto-Unfollow Only
            </label>
            <p className="auto-unfollow-hint">
              Tracks follow dates from API and list order estimate for 24h/48h auto-unfollow rules.
            </p>
            <button
              type="button"
              className="button-secondary"
              style={{ width: "100%", marginTop: 6 }}
              onClick={onSyncFollowHistory}
              disabled={Boolean(state.isScanningActive) || state.percentage < 100 || Boolean(state.scanIncomplete)}
            >
              🔄 Sync Follow Dates
            </button>
            <button
              type="button"
              className="button-secondary"
              style={{ width: "100%", marginTop: 6 }}
              onClick={onRetryRatioFetch}
              disabled={Boolean(state.isScanningActive) || state.percentage < 100 || Boolean(state.scanIncomplete)}
            >
              📊 Retry Ratios
            </button>
          </div>

          <div className="sidebar-buttons-grid">
            <button
              className="button-secondary danger-text"
              disabled={Boolean(state.isScanningActive) || !usersForDisplay.some(u => autoUnfollowIds.has(u.id))}
              onClick={() => {
                const candidateUsers = usersForDisplay.filter(u => autoUnfollowIds.has(u.id));
                const currentIds = new Set(state.selectedResults.map(u => u.id));
                const toAdd = candidateUsers.filter(u => !currentIds.has(u.id));
                setState({ ...state, selectedResults: [...state.selectedResults, ...toAdd] });
              }}
            >
              ⚡ Auto-Unfollow
            </button>
            <button
              className="button-secondary"
              disabled={Boolean(state.isScanningActive)}
              onClick={() => {
                const verifiedUsers = usersForDisplay.filter(u => u.is_verified);
                const currentIds = new Set(state.selectedResults.map(u => u.id));
                const toAdd = verifiedUsers.filter(u => !currentIds.has(u.id));
                setState({ ...state, selectedResults: [...state.selectedResults, ...toAdd] });
              }}
            >
              {t(lang, "verified")}
            </button>
            <button
              className="button-secondary"
              disabled={Boolean(state.isScanningActive)}
              onClick={() => {
                const privateUsers = usersForDisplay.filter(u => u.is_private);
                const currentIds = new Set(state.selectedResults.map(u => u.id));
                const toAdd = privateUsers.filter(u => !currentIds.has(u.id));
                setState({ ...state, selectedResults: [...state.selectedResults, ...toAdd] });
              }}
            >
              {t(lang, "private")}
            </button>
            <button
              className="button-secondary"
              disabled={Boolean(state.isScanningActive)}
              onClick={() => {
                const noPicUsers = usersForDisplay.filter(u => isWithoutProfilePicture(u));
                const currentIds = new Set(state.selectedResults.map(u => u.id));
                const toAdd = noPicUsers.filter(u => !currentIds.has(u.id));
                setState({ ...state, selectedResults: [...state.selectedResults, ...toAdd] });
              }}
            >
              {t(lang, "noPic")}
            </button>
            <button
              className="button-secondary danger-text"
              disabled={Boolean(state.isScanningActive)}
              onClick={() => {
                const badRatioUsers = usersForDisplay.filter(u =>
                  hasBadRatio(u.follower_count, u.following_count, customFilter.badRatioThreshold),
                );
                const currentIds = new Set(state.selectedResults.map(u => u.id));
                const toAdd = badRatioUsers.filter(u => !currentIds.has(u.id));
                setState({ ...state, selectedResults: [...state.selectedResults, ...toAdd] });
              }}
            >
              🔴 Bad Ratio
            </button>
            <button
              className="button-secondary danger-text"
              disabled={Boolean(state.isScanningActive)}
              onClick={() => setState({ ...state, selectedResults: [] })}
            >
              {t(lang, "clear")}
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
            <div style={{
              border: "none",
              borderTop: "1px solid rgba(255,255,255,0.1)",
              margin: "4px 0",
            }} />
            <p style={{ fontSize: "0.75rem", color: "rgba(255,255,255,0.4)", margin: 0 }}>
              Follow History
            </p>
            <button
              type="button"
              className="button-secondary"
              disabled={Boolean(state.isScanningActive)}
              onClick={() => exportFollowHistory()}
              title="Export follow history to a JSON file for backup"
            >
              📥 Export History
            </button>
            <button
              type="button"
              className="button-secondary"
              disabled={Boolean(state.isScanningActive)}
              onClick={() => importFileInputRef.current?.click()}
              title="Import follow history from a backup JSON file"
            >
              📤 Import History
            </button>
            <input
              ref={importFileInputRef}
              type="file"
              accept=".json"
              disabled={Boolean(state.isScanningActive)}
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                if (!file || state.isScanningActive) return;
                importFollowHistory(
                  file,
                  (count) => {
                    alert(`Imported ${count} entries from backup`);
                    onBumpFollowHistory();
                  },
                  (error) => {
                    alert(`Import failed: ${error}`);
                  },
                );
                e.currentTarget.value = "";
              }}
            />
            <button
              type="button"
              className="button-secondary danger-text"
              disabled={Boolean(state.isScanningActive)}
              onClick={() => {
                const confirmed = confirm(
                  "⚠️ Clear Follow History?\n\n" +
                  "This will PERMANENTLY DELETE all tracked follow dates.\n\n" +
                  "Are you sure you want to proceed?",
                );
                if (!confirmed) return;
                localStorage.removeItem(FOLLOW_HISTORY_STORAGE_KEY);
                cleanupOldFollows(0);
                alert("Follow history cleared");
                onBumpFollowHistory();
              }}
              title="Permanently delete all tracked follow dates (use Export first to backup)"
            >
              🗑️ Clear History
            </button>
          </div>
          {state.selectedResults.length > 0 && (
            <button
              className="button-secondary sidebar-whitelist-action"
              disabled={Boolean(state.isScanningActive)}
              onClick={handleSelectedWhitelistAction}
            >
              {state.currentTab === "non_whitelisted" ? t(lang, "addToWhitelist") : t(lang, "removeFromWhitelist")} ({state.selectedResults.length})
            </button>
          )}
          <div className="sidebar-stats metric-stack">
            <p><span>{t(lang, "displayed")}</span><strong>{usersForDisplay.length}</strong></p>
            <p><span>{t(lang, "totalScanned")}</span><strong>{state.totalScanned ?? state.results.length}</strong></p>
            <p className="whitelist-counter">
              <span>{t(lang, "whitelist")}</span><strong>★ {state.whitelistedResults.length}</strong>
            </p>
            <p className="unfollow-counter">
              <span className="unfollow-badge">⚠️ Auto-Unfollow</span><strong>{unfollowCandidates.length}</strong>
            </p>
            {unfollowCandidates.length > 0 && (
              <div className="unfollow-stats">
                <span className="stat-title">Candidates by rule</span>
                <div className="unfollow-stats-grid">
                  <span>📵 24h: {unfollowCandidates.filter(c => c.reason === "POSTED_NO_FOLLOWBACK").length}</span>
                  <span>⏰ 48h: {unfollowCandidates.filter(c => c.reason === "TIMEOUT_NO_FOLLOWBACK").length}</span>
                  <span>🎯 Ego: {unfollowCandidates.filter(c => c.reason === "EGO_AURA").length}</span>
                </div>
              </div>
            )}
          </div>

          {!state.isScanningActive && state.results.length > 0 && (
            <div className="sidebar-summary">
              <h4>{t(lang, "scanSummary")}</h4>
              <div className="summary-grid">
                <div className="summary-item">
                  <span>{t(lang, "nonFollowers")}</span>
                  <strong>{state.results.filter(u => !u.follows_viewer).length}</strong>
                </div>
                <div className="summary-item">
                  <span>{t(lang, "verified")}</span>
                  <strong>{state.results.filter(u => u.is_verified).length}</strong>
                </div>
                <div className="summary-item">
                  <span>{t(lang, "private")}</span>
                  <strong>{state.results.filter(u => u.is_private).length}</strong>
                </div>
              </div>
            </div>
          )}
          <div className="sidebar-footer-controls">
            <button
              className="button-control button-pause"
              disabled={!state.isScanningActive}
              onClick={pauseScan}
            >
              {scanningPaused ? t(lang, "resume") : t(lang, "pause")}
            </button>
            <div className="sidebar-pagination">
              <div className="pagination-controls">
                <a
                  onClick={() => {
                    if (state.page - 1 > 0) {
                      setState({
                        ...state,
                        page: state.page - 1,
                      });
                    }
                  }}
                >
                  ❮
                </a>
                <span>
                  {state.page}/{getMaxPage(usersForDisplay)}
                </span>
                <a
                  onClick={() => {
                    if (state.page < getMaxPage(usersForDisplay)) {
                      setState({
                        ...state,
                        page: state.page + 1,
                      });
                    }
                  }}
                >
                  ❯
                </a>
              </div>
            </div>
          </div>
        </div>
        <button
          className="unfollow"
          disabled={state.scanIncomplete || Boolean(state.isScanningActive) || state.selectedResults.length === 0}
          title={
            state.isScanningActive
              ? t(lang, "scanInProgressWait")
              : state.scanIncomplete
              ? t(lang, "unfollowDisabledPartialScan")
              : undefined
          }
          onClick={() => {
            if (state.scanIncomplete) {
              alert(t(lang, "unfollowDisabledPartialScan"));
              return;
            }
            if (!confirm(t(lang, "unfollowConfirm"))) {
              return;
            }
            setState(prevState => {
              if (prevState.status !== "scanning") {
                return prevState;
              }
              if (prevState.selectedResults.length === 0) {
                alert(t(lang, "selectAtLeastOneUser"));
                return prevState;
              }
              const newState: State = {
                ...prevState,
                status: "unfollowing",
                percentage: 0,
                unfollowLog: [],
                filter: {
                  showSucceeded: true,
                  showFailed: true,
                },
              };
              return newState;
            });
          }}
        >
          {t(lang, "unfollowCount", state.selectedResults.length)}
        </button>
      </aside>
      <article className="results-container">
        {state.scanIncomplete && (
          <div className="scan-warning-banner scan-incomplete-banner" role="alert">
            <span>{t(lang, "partialScanWarning")}</span>
          </div>
        )}
        <nav className="tabs-container">
          <button
            type="button"
            className={`tab ${state.currentTab === "non_whitelisted" ? "tab-active" : ""}`}
            onClick={() => {
              if (state.currentTab === "non_whitelisted") {
                return;
              }
              setState({
                ...state,
                currentTab: "non_whitelisted",
                page: 1,
              });
            }}
          >
            {t(lang, "nonWhitelistedTab")}
          </button>
          <button
            type="button"
            className={`tab ${state.currentTab === "whitelisted" ? "tab-active" : ""}`}
            onClick={() => {
              if (state.currentTab === "whitelisted") {
                return;
              }
              setState({
                ...state,
                currentTab: "whitelisted",
                page: 1,
              });
            }}
          >
            {t(lang, "whitelistedTab")}
          </button>
        </nav>
        {getCurrentPageUnfollowers(usersForDisplay, state.page).map(user => {
          const firstLetter = user.username.substring(0, 1).toUpperCase();
          const candidate = unfollowCandidates.find(c => c.user.id === user.id);
          const followEntry = getFollowEntryForUser(user.id);
          const reasonBadge = candidate ? getUnfollowReasonBadge(candidate.reason) : null;
          const isWhitelisted = state.whitelistedResults.some(r => r.id === user.id);
          return (
            <React.Fragment key={user.id}>
              {firstLetter !== currentLetter && onNewLetter(firstLetter)}
              <label className="result-item">
                <div className="flex grow align-center">
                  <div
                    className="avatar-container"
                    onClick={(e: React.MouseEvent<HTMLDivElement>) => {
                      // Prevent selecting result when trying to add to whitelist.
                      e.preventDefault();
                      e.stopPropagation();
                      if (state.isScanningActive) {
                        return;
                      }
                      let whitelistedResults: readonly UserNode[] = [];
                      switch (state.currentTab) {
                        case "non_whitelisted":
                          whitelistedResults = state.whitelistedResults.some(result => result.id === user.id)
                            ? state.whitelistedResults
                            : [...state.whitelistedResults, user];
                          break;

                        case "whitelisted":
                          whitelistedResults = state.whitelistedResults.filter(
                            result => result.id !== user.id,
                          );
                          break;

                        default:
                          assertUnreachable(state.currentTab);
                      }
                      saveWhitelist(whitelistedResults);
                      setState({
                        ...state,
                        whitelistedResults,
                        selectedResults: state.selectedResults.filter(result => result.id !== user.id),
                      });
                    }}
                  >
                    <img
                      className="avatar"
                      alt={user.username}
                      src={user.profile_pic_url}
                    />
                    <span className="avatar-icon-overlay-container">
                      {state.currentTab === "non_whitelisted" ? (
                        <UserCheckIcon />
                      ) : (
                        <UserUncheckIcon />
                      )}
                    </span>
                  </div>
                  <div className="flex column m-medium">
                    <a
                      className="fs-xlarge"
                      target="_blank"
                      href={`/${user.username}`}
                      rel="noreferrer"
                    >
                      {user.username}
                    </a>
                    <span className="fs-medium">{user.full_name}</span>
                    {followEntry && (
                      <span className="follow-tracked-label" title={`Source: ${followEntry.followDateSource ?? "unknown"}`}>
                        Followed {formatFollowAge(followEntry)} ago
                        {followEntry.followDateSource === "estimated" ? " (est.)" : ""}
                      </span>
                    )}
                  </div>
                  {user.is_verified && <div className="verified-badge">✔</div>}
                  {user.is_private && (
                    <div className="flex justify-center w-100">
                      <span className="private-indicator">{t(lang, "private")}</span>
                    </div>
                  )}
                  <RatioBadge
                    followerCount={user.follower_count}
                    followingCount={user.following_count}
                  />
                  {reasonBadge && (
                    <div className="unfollow-reason-badge" title={`Auto-unfollow: ${reasonBadge.text}`}>
                      {reasonBadge.emoji} {reasonBadge.text}
                    </div>
                  )}
                </div>
                <div className="flex align-center gap-small">
                  <button
                    type="button"
                    className={`track-follow-button ${followEntry ? "tracked" : ""}`}
                    disabled={Boolean(state.isScanningActive)}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onTrackFollow(user);
                    }}
                    title={followEntry
                      ? "Reset follow time to now (restarts 24h/48h timers — confirm)"
                      : "Track as followed now"}
                  >
                    {followEntry ? "✓" : "+"}
                  </button>
                  <button
                    type="button"
                    className={`whitelist-star-button ${isWhitelisted ? "active" : ""}`}
                    disabled={Boolean(state.isScanningActive)}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const whitelistedResults = isWhitelisted
                        ? state.whitelistedResults.filter(r => r.id !== user.id)
                        : [...state.whitelistedResults, user];
                      saveWhitelist(whitelistedResults);
                      setState({
                        ...state,
                        whitelistedResults,
                        selectedResults: state.selectedResults.filter(result => result.id !== user.id),
                      });
                    }}
                    title={isWhitelisted ? t(lang, "removeFromWhitelist") : t(lang, "addToWhitelist")}
                  >
                    ★
                  </button>
                  <input
                    className="account-checkbox"
                    type="checkbox"
                    disabled={Boolean(state.isScanningActive)}
                    checked={state.selectedResults.some(result => result.id === user.id)}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => toggleUser(e.currentTarget.checked, user)}
                  />
                </div>
              </label>
            </React.Fragment>
          );
        })}
      </article>
    </section>
  );
};
