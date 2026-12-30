-- Receipt-level history. Invalid input leaves a line number and a code, never user text.
CREATE TABLE batches (
    digest TEXT PRIMARY KEY,
    row_count INTEGER NOT NULL CHECK (row_count > 0),
    rejected INTEGER NOT NULL CHECK (rejected BETWEEN 0 AND row_count)
) STRICT;

CREATE TABLE lanes (
    lane TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    sla_hours INTEGER NOT NULL CHECK (sla_hours > 0)
) STRICT;

CREATE TABLE scans (
    digest TEXT NOT NULL REFERENCES batches,
    line INTEGER NOT NULL CHECK (line > 0),
    event TEXT NOT NULL,
    parcel TEXT NOT NULL,
    lane TEXT NOT NULL REFERENCES lanes,
    step INTEGER NOT NULL CHECK (step BETWEEN 1 AND 4),
    happened INTEGER NOT NULL,
    received INTEGER NOT NULL CHECK (received >= happened),
    PRIMARY KEY (digest, line)
) STRICT;

CREATE INDEX scans_event ON scans (event, parcel);
CREATE INDEX scans_parcel ON scans (parcel, event);

CREATE TABLE rejects (
    digest TEXT NOT NULL REFERENCES batches,
    line INTEGER NOT NULL CHECK (line > 0),
    reason TEXT NOT NULL,
    PRIMARY KEY (digest, line)
) STRICT;

-- One row per distinct business payload, independent of retries and ingest order.
CREATE TABLE facts (
    parcel TEXT NOT NULL,
    step INTEGER NOT NULL,
    happened INTEGER NOT NULL,
    event TEXT NOT NULL,
    lane TEXT NOT NULL REFERENCES lanes,
    received INTEGER NOT NULL,
    copies INTEGER NOT NULL CHECK (copies >= 1),
    conflict INTEGER NOT NULL CHECK (conflict IN (0, 1)),
    reordered INTEGER NOT NULL CHECK (reordered IN (0, 1)),
    PRIMARY KEY (parcel, step, happened, event, lane)
) STRICT;

CREATE INDEX facts_event ON facts (event);

-- One row per parcel, including suspended chains for operator inspection.
CREATE TABLE journeys (
    parcel TEXT PRIMARY KEY,
    lane TEXT NOT NULL REFERENCES lanes,
    stage INTEGER NOT NULL,
    started INTEGER,
    finished INTEGER,
    duration INTEGER,
    issue TEXT,
    steps INTEGER NOT NULL,
    retries INTEGER NOT NULL,
    reordered INTEGER NOT NULL,
    max_lag INTEGER NOT NULL,
    on_time INTEGER CHECK (on_time IN (0, 1))
) STRICT;

CREATE VIEW totals AS
WITH activity AS (
    SELECT COALESCE(SUM(row_count), 0) AS raw,
           COALESCE(SUM(rejected), 0) AS rejects
    FROM batches
),
attempts AS (
    SELECT COALESCE(SUM(copies), 0) AS naive FROM facts WHERE step = 4
),
final AS (
    SELECT COUNT(*) AS parcels,
           COUNT(*) FILTER (WHERE issue IS NOT NULL) AS held,
           COALESCE(SUM(steps) FILTER (WHERE issue IS NULL), 0) AS trusted,
           COALESCE(SUM(steps) FILTER (WHERE issue IS NOT NULL), 0) AS suspended,
           COALESCE(SUM(retries), 0) AS retries,
           COUNT(on_time) AS delivered,
           COALESCE(SUM(on_time), 0) AS punctual,
           COUNT(*) FILTER (WHERE reordered > 0) AS reordered
    FROM journeys
)
SELECT *, rejects + suspended AS quarantined, naive - delivered AS overcount
FROM activity CROSS JOIN attempts CROSS JOIN final;
