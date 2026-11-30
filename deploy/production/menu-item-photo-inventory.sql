-- READY photos stay in the encrypted backup even when an item is on the stop-list.
-- Only matching visible objects may be selected in quarantine or repaired in place.
SELECT coalesce(json_agg(json_build_array(p.object_key, p.size_bytes, p.checksum_sha256,
    encode(sha256(convert_to(jsonb_build_array('menu-item', p.venue_id, p.item_id, p.id, p.mime_type,
        i.category_id, v.status, sub.status, c.is_active, i.is_available)::text, 'UTF8')), 'hex'),
    (v.status = 'PUBLISHED' AND sub.status IN ('TRIAL','ACTIVE','PAST_DUE')
       AND c.is_active AND i.is_available) IS TRUE) ORDER BY p.object_key), '[]')
FROM menu_item_photos p
JOIN menu_item_photo_cleanup j ON j.object_key = p.object_key
JOIN menu_items i ON (i.id, i.venue_id) = (p.item_id, p.venue_id)
JOIN menu_categories c ON (c.id, c.venue_id) = (i.category_id, p.venue_id)
JOIN venues v ON v.id = p.venue_id
LEFT JOIN venue_subscriptions sub ON sub.venue_id = v.id
WHERE p.status = 'READY' AND p.current_slot = 1 AND j.due_at IS NULL AND j.deleted_at IS NULL;
