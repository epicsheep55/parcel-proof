-- A colliding ID can implicate a parcel from an earlier batch.
-- Every valid variant of any incoming ID is in the rebuild set.
DELETE FROM facts WHERE parcel IN (SELECT parcel FROM affected);

WITH variants AS (
    SELECT parcel, step, happened, event, lane,
           MIN(received) AS received, COUNT(*) AS copies
    FROM scans
    WHERE parcel IN (SELECT parcel FROM affected)
    GROUP BY parcel, step, happened, event, lane
),
cross_boundary AS (
    -- A rebuild of A may include a previous A/B collision where B is unchanged.
    SELECT DISTINCT v.event
    FROM variants AS v
    WHERE EXISTS (SELECT 1 FROM facts AS old WHERE old.event = v.event)
),
flagged AS (
    SELECT v.*,
           (COUNT(*) OVER (PARTITION BY v.event) > 1
            OR c.event IS NOT NULL) AS conflict,
           MAX(v.step) OVER (
               PARTITION BY v.parcel ORDER BY v.received
               GROUPS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
           ) AS earlier_peak
    FROM variants AS v
    LEFT JOIN cross_boundary AS c ON c.event = v.event
)
INSERT INTO facts (parcel, step, happened, event, lane, received, copies, conflict, reordered)
SELECT parcel, step, happened, event, lane, received, copies, conflict,
       COALESCE(step < earlier_peak, 0)
FROM flagged;
