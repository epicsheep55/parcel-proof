DELETE FROM journeys WHERE parcel IN (SELECT parcel FROM affected);

WITH scans_by_stage AS (
    SELECT f.*,
           FIRST_VALUE(lane) OVER scan_order AS origin,
           LAG(happened) OVER scan_order AS prior_time
    FROM facts AS f
    WHERE parcel IN (SELECT parcel FROM affected)
    WINDOW scan_order AS (
        PARTITION BY parcel ORDER BY step, happened, event, lane
    )
),
rollup AS (
    SELECT parcel, origin AS lane, MAX(step) AS stage,
           MIN(happened) FILTER (WHERE step = 1) AS started,
           MAX(happened) FILTER (WHERE step = 4) AS finished,
           CASE
               WHEN MAX(conflict) THEN 'id_conflict'
               WHEN COUNT(DISTINCT lane) > 1 THEN 'lane_change'
               WHEN COUNT(*) > COUNT(DISTINCT step) THEN 'stage_collision'
               WHEN MIN(step) > 1 THEN 'no_origin'
               WHEN COUNT(*) < MAX(step) THEN 'missing_step'
               WHEN MAX(happened <= prior_time) THEN 'clock_order'
           END AS issue,
           COUNT(*) AS steps,
           SUM(copies - 1) AS retries,
           SUM(reordered) AS reordered,
           MAX(received - happened) AS max_lag
    FROM scans_by_stage
    GROUP BY parcel, origin
)
INSERT INTO journeys
    (parcel, lane, stage, started, finished, duration, issue,
     steps, retries, reordered, max_lag, on_time)
SELECT r.parcel, r.lane, r.stage, r.started, r.finished,
       CASE WHEN r.issue IS NULL THEN r.finished - r.started END,
       r.issue, r.steps, r.retries, r.reordered, r.max_lag,
       CASE WHEN r.issue IS NULL AND r.stage = 4
            THEN r.finished - r.started <= l.sla_hours * 3600 END
FROM rollup AS r
JOIN lanes AS l ON l.lane = r.lane;
