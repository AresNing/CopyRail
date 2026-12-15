//! Timeline reads share one SQLite connection. Wait asynchronously for a slot
//! before using the blocking pool so a burst of UI requests cannot tie up
//! multiple threads waiting on the same connection mutex.
use std::{str::FromStr, sync::Arc};

use chrono::{TimeZone, Utc};
use paste_domain::{
    ClipId, ClipItem, DeviceId, OpeningPosition, Pinboard, PinboardId, PinboardTab, RailPosition,
    SearchFacets, SearchFilters, SearchPage, SearchQuery,
};
use paste_storage::SqliteStore;
use serde::{Deserialize, Serialize};
use tauri::{State, WebviewWindow};

use super::{ApiError, ApiResult, ClipRequest, DesktopState};

pub(super) async fn read<T: Send + 'static>(
    store: &Arc<SqliteStore>,
    query: impl FnOnce(&SqliteStore) -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    static SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let permit = SLOT.acquire().await.map_err(ApiError::storage)?;
    let store = Arc::clone(store);
    tokio::task::spawn_blocking(move || {
        // Even if the window drops its future, hold the slot through the query.
        let _permit = permit;
        query(&store)
    })
    .await
    .map_err(ApiError::storage)?
}

#[derive(Debug, Deserialize)]
pub struct HistoryRequest {
    limit: u32,
    offset: u32,
}

#[derive(Debug, Deserialize)]
pub struct SearchRequest {
    text: String,
    pinboard_id: Option<String>,
    content_kinds: Vec<paste_domain::ContentKind>,
    source_bundle_ids: Vec<String>,
    device_ids: Vec<String>,
    copied_after_ms: Option<i64>,
    copied_before_ms: Option<i64>,
    limit: u32,
    offset: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPositionResult {
    position: u32,
}

fn parse_timestamp(milliseconds: i64) -> ApiResult<chrono::DateTime<Utc>> {
    Utc.timestamp_millis_opt(milliseconds)
        .single()
        .ok_or_else(|| ApiError::invalid("timestamp is outside the supported range"))
}

/// Only compared within the lifetime of this store and WebView.
#[tauri::command]
pub async fn history_revision(state: State<'_, DesktopState>) -> ApiResult<(i64, i64)> {
    read(&state.store, |store| {
        store.history_revision().map_err(ApiError::storage)
    })
    .await
}

#[tauri::command]
pub async fn list_history(
    _window: WebviewWindow,
    state: State<'_, DesktopState>,
    request: HistoryRequest,
) -> ApiResult<Vec<ClipItem>> {
    #[cfg(debug_assertions)]
    if let Some(profile) = &state.native_test {
        profile.tab_diagnostics.observe(&_window, None, false);
    }
    let page = SearchPage::new(request.limit, request.offset);
    read(&state.store, move |store| {
        store.list_history(page).map_err(ApiError::storage)
    })
    .await
}

#[tauri::command]
pub async fn search_history(
    _window: WebviewWindow,
    state: State<'_, DesktopState>,
    request: SearchRequest,
) -> ApiResult<Vec<ClipItem>> {
    let pinboard_ids: Vec<PinboardId> = request
        .pinboard_id
        .map(|value| {
            PinboardId::from_str(&value).map_err(|error| ApiError::invalid(error.to_string()))
        })
        .transpose()?
        .into_iter()
        .collect();
    #[cfg(debug_assertions)]
    if let Some(profile) = &state.native_test {
        let search = !request.text.is_empty()
            || !request.content_kinds.is_empty()
            || !request.source_bundle_ids.is_empty()
            || !request.device_ids.is_empty()
            || request.copied_after_ms.is_some()
            || request.copied_before_ms.is_some();
        profile
            .tab_diagnostics
            .observe(&_window, pinboard_ids.first().copied(), search);
    }
    let device_ids = request
        .device_ids
        .into_iter()
        .map(|value| {
            DeviceId::from_str(&value).map_err(|error| ApiError::invalid(error.to_string()))
        })
        .collect::<ApiResult<Vec<_>>>()?;
    let copied_after = request.copied_after_ms.map(parse_timestamp).transpose()?;
    let copied_before = request.copied_before_ms.map(parse_timestamp).transpose()?;
    read(&state.store, move |store| {
        store
            .search_items(
                &SearchQuery {
                    text: request.text,
                    filters: SearchFilters {
                        pinboard_ids,
                        content_kinds: request.content_kinds,
                        source_bundle_ids: request.source_bundle_ids,
                        device_ids,
                        copied_after,
                        copied_before,
                    },
                },
                SearchPage::new(request.limit, request.offset),
            )
            .map_err(ApiError::storage)
    })
    .await
}

#[tauri::command]
pub async fn list_search_facets(state: State<'_, DesktopState>) -> ApiResult<SearchFacets> {
    read(&state.store, |store| {
        store.list_search_facets().map_err(ApiError::storage)
    })
    .await
}

#[tauri::command]
pub async fn history_position(
    state: State<'_, DesktopState>,
    request: ClipRequest,
) -> ApiResult<HistoryPositionResult> {
    let clip_id =
        ClipId::from_str(&request.clip_id).map_err(|error| ApiError::invalid(error.to_string()))?;
    read(&state.store, move |store| {
        store
            .history_position(clip_id)
            .map(|position| HistoryPositionResult { position })
            .map_err(ApiError::storage)
    })
    .await
}

#[tauri::command]
pub async fn list_pinboard_tabs(state: State<'_, DesktopState>) -> ApiResult<Vec<PinboardTab>> {
    read(&state.store, |store| {
        store.list_pinboard_tabs().map_err(ApiError::storage)
    })
    .await
}

#[tauri::command]
pub async fn list_pinboards(state: State<'_, DesktopState>) -> ApiResult<Vec<Pinboard>> {
    read(&state.store, |store| {
        store.list_pinboards().map_err(ApiError::storage)
    })
    .await
}

#[tauri::command]
pub async fn get_rail_opening(
    state: State<'_, DesktopState>,
) -> ApiResult<(OpeningPosition, Option<RailPosition>)> {
    read(&state.store, |store| {
        let mode = store
            .load_desktop_preferences()
            .map_err(ApiError::storage)?
            .opening_position;
        // A stale or malformed bookmark cannot delay opening the default view.
        let position = match mode {
            OpeningPosition::Latest => None,
            OpeningPosition::Last => store.load_rail_position().map_err(ApiError::storage)?,
        };
        Ok((mode, position))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "current_thread")]
    async fn dispatches_off_the_executor_and_releases_the_slot_after_errors() {
        let store = Arc::new(SqliteStore::open_in_memory().expect("in-memory store"));
        let caller = std::thread::current().id();
        let error = read(&store, move |_| {
            assert_ne!(std::thread::current().id(), caller);
            Err::<(), _>(ApiError::invalid("invalid history query"))
        })
        .await
        .expect_err("request error");
        assert_eq!(error.code, "invalid_request");
        let items = read(&store, |db| {
            db.list_history(SearchPage::default())
                .map_err(ApiError::storage)
        })
        .await
        .expect("next request");
        assert!(items.is_empty());
    }
}
