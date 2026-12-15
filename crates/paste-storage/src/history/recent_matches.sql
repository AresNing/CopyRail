SELECT c.id, 0.0 AS rank FROM (
    SELECT rowid AS doc_id FROM clip_search
    WHERE clip_search MATCH ? AND rowid BETWEEN ? AND ?
    ORDER BY rowid DESC LIMIT -1
) matches CROSS JOIN clip_search_documents c ON c.doc_id = matches.doc_id
WHERE c.last_copied_at_ms > ?
