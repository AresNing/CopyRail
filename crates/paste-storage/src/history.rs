//! Search and timeline pagination over the live v19 document projection.
use super::{SqliteStore, StorageError, corrupt, load_clip, repeat_placeholders};
use paste_domain::{
    ClipId, ClipItem, DeviceFacet, DeviceId, SearchFacets, SearchHit, SearchPage, SearchQuery,
    SourceFacet,
};
use rusqlite::{Connection, OptionalExtension, params, params_from_iter, types::Value};
use std::{
    collections::{HashMap, HashSet},
    str::FromStr,
};

impl SqliteStore {
    /// Compare these counters only within a single open store. total_changes
    /// covers this connection, while data_version tracks commits from others.
    pub fn history_revision(&self) -> Result<(i64, i64), StorageError> {
        let connection = self.lock()?;
        let local = connection.query_row("SELECT total_changes()", [], |row| row.get(0))?;
        let external = connection.query_row("PRAGMA data_version", [], |row| row.get(0))?;
        Ok((local, external))
    }

    pub fn list_history(&self, page: SearchPage) -> Result<Vec<ClipItem>, StorageError> {
        self.search_items(&SearchQuery::default(), page)
    }

    /// Distinct sources in first-requested order. Reject the entire selection
    /// if any clip is absent from the live snapshot, even for a repeated source.
    pub fn source_bundle_ids(&self, ids: &[ClipId]) -> Result<Vec<String>, StorageError> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let keys = ids.iter().map(ToString::to_string).collect::<Vec<_>>();
        let sql = format!(
            "SELECT id, source_bundle_id FROM clips WHERE deleted_at_ms IS NULL AND id IN ({})",
            repeat_placeholders(keys.len())
        );
        let sources = {
            let connection = self.lock()?;
            let mut statement = connection.prepare_cached(&sql)?;
            statement
                .query_map(params_from_iter(&keys), |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<Result<HashMap<_, _>, _>>()?
        };
        // IN does not preserve the caller's ordering.
        let mut seen = HashSet::new();
        let mut bundles = Vec::new();
        for key in keys {
            let bundle = sources.get(&key).ok_or(StorageError::NotFound)?;
            if seen.insert(bundle) {
                bundles.push(bundle.clone());
            }
        }
        Ok(bundles)
    }

    pub fn history_position(&self, id: ClipId) -> Result<u32, StorageError> {
        let connection = self.lock()?;
        // The v19 live projection already has a covering (time, id) index.
        // A single snapshot also distinguishes a missing clip from position 0.
        let position: i64 = connection
            .prepare_cached(
                "SELECT (SELECT COUNT(*) FROM clip_search_documents newer
                         WHERE (newer.last_copied_at_ms, newer.id) >
                               (item.last_copied_at_ms, item.id))
                 FROM clip_search_documents item WHERE item.id = ?1",
            )?
            .query_row(params![id.to_string()], |row| row.get(0))
            .optional()?
            .ok_or(StorageError::NotFound)?;
        u32::try_from(position).map_err(|error| corrupt("history position", error))
    }

    pub fn list_search_facets(&self) -> Result<SearchFacets, StorageError> {
        let connection = self.lock()?;
        // Source and device counts describe one snapshot even if another
        // process inserts or deletes a clip between the two aggregates.
        let tx = connection.unchecked_transaction()?;
        let mut source_statement = tx.prepare_cached(
            "SELECT source_bundle_id, MAX(source_display_name), COUNT(*)
             FROM clips WHERE deleted_at_ms IS NULL
             GROUP BY source_bundle_id
             ORDER BY COUNT(*) DESC, MAX(source_display_name)",
        )?;
        let sources = source_statement
            .query_map([], |row| {
                Ok(SourceFacet {
                    bundle_identifier: row.get(0)?,
                    display_name: row.get(1)?,
                    item_count: row.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(source_statement);

        let mut device_statement = tx.prepare_cached(
            "SELECT device_id, MAX(device_display_name), COUNT(*)
             FROM clips WHERE deleted_at_ms IS NULL
             GROUP BY device_id
             ORDER BY COUNT(*) DESC, MAX(device_display_name)",
        )?;
        let raw_devices = device_statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, u32>(2)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(device_statement);
        tx.commit()?;
        let devices = raw_devices
            .into_iter()
            .map(|(id, display_name, item_count)| {
                Ok(DeviceFacet {
                    id: DeviceId::from_str(&id)
                        .map_err(|error| corrupt("facet device id", error))?,
                    display_name,
                    item_count,
                })
            })
            .collect::<Result<Vec<_>, StorageError>>()?;
        Ok(SearchFacets { sources, devices })
    }

    pub fn search(
        &self,
        query: &SearchQuery,
        page: SearchPage,
    ) -> Result<Vec<SearchHit>, StorageError> {
        self.read_page(query, page, true, |item, rank| SearchHit { item, rank })
    }

    /// Same complete match set, filters, recency and pagination as `search`,
    /// without calculating relevance metadata the timeline/MCP do not consume.
    pub fn search_items(
        &self,
        query: &SearchQuery,
        page: SearchPage,
    ) -> Result<Vec<ClipItem>, StorageError> {
        self.read_page(query, page, false, |item, _| item)
    }

    fn read_page<T>(
        &self,
        query: &SearchQuery,
        page: SearchPage,
        include_rank: bool,
        project: impl Fn(ClipItem, f64) -> T,
    ) -> Result<Vec<T>, StorageError> {
        let connection = self.lock()?;
        // Keep the bounds, matches, and clip hydration on the same snapshot,
        // including when an independent MCP or desktop connection writes.
        let tx = connection.unchecked_transaction()?;
        let rows = page_rows(&tx, query, page, include_rank)?;
        let hits = rows
            .into_iter()
            .map(|(id, rank)| load_clip(&tx, &id).map(|item| project(item, rank)))
            .collect::<Result<Vec<_>, StorageError>>()?;
        tx.commit()?;
        Ok(hits)
    }
}

fn page_rows(
    connection: &Connection,
    query: &SearchQuery,
    page: SearchPage,
    include_rank: bool,
) -> Result<Vec<(String, f64)>, StorageError> {
    // Limit the *probe*, never the search. Every clip strictly newer than the
    // window's oldest timestamp falls within its inclusive rowid bounds.
    // Exclude the entire boundary timestamp to avoid splitting UUID ties.
    // A full page is therefore final. On a short page retry the complete FTS.
    if !include_rank
        && !query.text.trim().is_empty()
        && query.filters.pinboard_ids.is_empty()
        && query.filters.copied_before.is_none()
        && page.offset == 0
        && page.limit > 0
        && let Some(window) = connection
            .prepare_cached(include_str!("history/recent_window.sql"))?
            .query_row([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .optional()?
    {
        let rows = select_rows(connection, query, page, false, Some(window))?;
        if rows.len() == page.limit as usize {
            return Ok(rows);
        }
    }
    select_rows(connection, query, page, include_rank, None)
}

fn select_rows(
    connection: &Connection,
    query: &SearchQuery,
    page: SearchPage,
    include_rank: bool,
    recent: Option<(i64, i64, i64)>,
) -> Result<Vec<(String, f64)>, StorageError> {
    let has_text = !query.text.trim().is_empty();
    let ordered_board = !has_text && query.filters.pinboard_ids.len() == 1;
    let mut sql = if recent.is_some() {
        include_str!("history/recent_matches.sql").to_owned()
    } else if has_text && !include_rank {
        // Visit newer document IDs first to reduce top-N sort churn in the
        // common append-heavy workload. LIMIT -1 deliberately retains ALL
        // matches: recopy/import timestamps may disagree with document IDs.
        // Only the final, authoritative timestamp/UUID order is paginated.
        "SELECT c.id, 0.0 AS rank FROM (
                SELECT rowid AS doc_id FROM clip_search WHERE clip_search MATCH ?
                ORDER BY rowid DESC LIMIT -1
             ) matches CROSS JOIN clip_search_documents c ON c.doc_id = matches.doc_id"
            .to_owned()
    } else if has_text {
        "SELECT c.id, bm25(clip_search) AS rank
             FROM clip_search JOIN clip_search_documents c ON c.doc_id = clip_search.rowid"
            .to_owned()
    } else if ordered_board {
        // Start from this board's membership index instead of probing its
        // membership/position for every live item in the entire history.
        "SELECT c.id, 0.0 AS rank
             FROM pinboard_items pi JOIN clips c ON c.id = pi.clip_id"
            .to_owned()
    } else {
        "SELECT c.id, 0.0 AS rank FROM clip_search_documents c".to_owned()
    };
    if recent.is_none() {
        sql.push_str(if ordered_board {
            " WHERE c.deleted_at_ms IS NULL"
        } else {
            " WHERE 1 = 1"
        });
    }
    let mut values = Vec::<Value>::new();

    if has_text {
        if include_rank {
            sql.push_str(" AND clip_search MATCH ?");
        }
        values.push(Value::Text(fts_expression(&query.text)));
        if let Some((min_doc_id, max_doc_id, oldest_time)) = recent {
            values.push(Value::Integer(min_doc_id));
            values.push(Value::Integer(max_doc_id));
            values.push(Value::Integer(oldest_time));
        }
    }
    append_in_filter(
        &mut sql,
        &mut values,
        "c.content_kind",
        query
            .filters
            .content_kinds
            .iter()
            .map(|kind| kind.as_str().to_owned()),
    );
    append_in_filter(
        &mut sql,
        &mut values,
        "c.source_bundle_id",
        query.filters.source_bundle_ids.iter().cloned(),
    );
    append_in_filter(
        &mut sql,
        &mut values,
        "c.device_id",
        query.filters.device_ids.iter().map(ToString::to_string),
    );
    if ordered_board {
        sql.push_str(" AND pi.pinboard_id = ?");
        values.push(Value::Text(query.filters.pinboard_ids[0].to_string()));
    } else if !query.filters.pinboard_ids.is_empty() {
        let placeholders = repeat_placeholders(query.filters.pinboard_ids.len());
        sql.push_str(&format!(
            " AND EXISTS (SELECT 1 FROM pinboard_items pi \
                 WHERE pi.clip_id = c.id AND pi.pinboard_id IN ({placeholders}))"
        ));
        values.extend(
            query
                .filters
                .pinboard_ids
                .iter()
                .map(|id| Value::Text(id.to_string())),
        );
    }
    if let Some(after) = query.filters.copied_after {
        sql.push_str(" AND c.last_copied_at_ms >= ?");
        values.push(Value::Integer(after.timestamp_millis()));
    }
    if let Some(before) = query.filters.copied_before {
        sql.push_str(" AND c.last_copied_at_ms <= ?");
        values.push(Value::Integer(before.timestamp_millis()));
    }
    if ordered_board {
        sql.push_str(" ORDER BY pi.position ASC, c.last_copied_at_ms DESC, c.id DESC");
    } else {
        // BM25 is metadata. Always page by the authoritative time and UUID.
        sql.push_str(" ORDER BY c.last_copied_at_ms DESC, c.id DESC");
    }
    sql.push_str(" LIMIT ? OFFSET ?");
    values.push(Value::Integer(i64::from(page.limit)));
    values.push(Value::Integer(i64::from(page.offset)));

    let mut statement = connection.prepare_cached(&sql)?;
    let rows = statement
        .query_map(params_from_iter(values), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(rows)
}

fn fts_expression(text: &str) -> String {
    text.split_whitespace()
        .filter(|token| !token.is_empty())
        .map(|token| format!("\"{}\"*", token.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" AND ")
}

fn append_in_filter(
    sql: &mut String,
    values: &mut Vec<Value>,
    column: &str,
    source: impl ExactSizeIterator<Item = String>,
) {
    if source.len() == 0 {
        return;
    }
    sql.push_str(&format!(
        " AND {column} IN ({})",
        repeat_placeholders(source.len())
    ));
    values.extend(source.map(Value::Text));
}
