-- V150 branding inventory. Call from the PostgreSQL snapshot used for the logical dump.
-- Row: [immutable object key, normalized size, SHA-256, policy fingerprint, public eligibility].
-- Keep the branding projection separately for private quarantine selection.
-- Only current references are archived. The database dump preserves retired assets and tombstones.
WITH slots AS (
    SELECT venue_id, 'logo' AS kind, logo_id AS image_id FROM venue_branding WHERE logo_id IS NOT NULL
    UNION ALL
    SELECT venue_id, 'cover', cover_id FROM venue_branding WHERE cover_id IS NOT NULL
), current_assets AS (
    SELECT a.object_key, a.size_bytes, a.checksum_sha256, a.id, s.kind, s.venue_id,
           v.status, sub.status AS subscription,
           v.status = 'PUBLISHED' AND (sub.venue_id IS NULL OR lower(sub.status) IN ('trial','active','past_due')) AS selectable
    FROM slots s
    JOIN venue_branding_assets a ON a.venue_id=s.venue_id AND a.id=s.image_id
    JOIN venues v ON v.id=s.venue_id
    LEFT JOIN venue_subscriptions sub ON sub.venue_id=s.venue_id
    WHERE a.due_at IS NULL AND a.cleanup_claimed_at IS NULL AND a.deleted_at IS NULL
)
SELECT coalesce(json_agg(json_build_array(object_key, size_bytes, checksum_sha256,
    encode(sha256(convert_to(jsonb_build_array('branding', venue_id, kind, id, status, subscription)::text, 'UTF8')), 'hex'),
    selectable IS TRUE) ORDER BY object_key), '[]')
FROM current_assets;
