-- Bound both ends of the FTS scan. An import can put the newest clips first
-- and leave a long tail of higher document IDs with older timestamps.
-- Skip the probe for short histories or a sparse / widely reordered ID range.
SELECT MIN(doc_id), MAX(doc_id), MIN(last_copied_at_ms)
FROM (
    SELECT doc_id, last_copied_at_ms FROM clip_search_documents
    ORDER BY last_copied_at_ms DESC, id DESC LIMIT 2048
)
HAVING COUNT(*) = 2048 AND MAX(doc_id) - MIN(doc_id) < 8192
