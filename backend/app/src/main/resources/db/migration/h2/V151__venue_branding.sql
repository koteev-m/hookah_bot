-- Assets are retained independently of the venue so a cascade cannot lose cleanup obligations.
CREATE TABLE venue_branding_assets (
    id UUID PRIMARY KEY,
    venue_id BIGINT NOT NULL,
    object_key VARCHAR(100) NOT NULL UNIQUE,
    mime_type VARCHAR(24) NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png')),
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    checksum_sha256 VARCHAR(64) NOT NULL,
    due_at TIMESTAMP WITH TIME ZONE,
    cleanup_claimed_at TIMESTAMP WITH TIME ZONE,
    deleted_at TIMESTAMP WITH TIME ZONE,
    UNIQUE (venue_id, id)
);
CREATE INDEX venue_branding_assets_due_idx ON venue_branding_assets (due_at, id);

CREATE TABLE venue_branding (
    venue_id BIGINT PRIMARY KEY REFERENCES venues (id) ON DELETE CASCADE,
    revision BIGINT NOT NULL CHECK (revision > 0),
    accent VARCHAR(12) NOT NULL CHECK (accent IN ('neutral', 'warm', 'pine')),
    crop_x INTEGER NOT NULL CHECK (crop_x BETWEEN 0 AND 100),
    crop_y INTEGER NOT NULL CHECK (crop_y BETWEEN 0 AND 100),
    logo_id UUID,
    cover_id UUID,
    CHECK (logo_id IS NULL OR cover_id IS NULL OR logo_id <> cover_id),
    FOREIGN KEY (venue_id, logo_id) REFERENCES venue_branding_assets (venue_id, id),
    FOREIGN KEY (venue_id, cover_id) REFERENCES venue_branding_assets (venue_id, id)
);
