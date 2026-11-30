-- Fix KAPOK room names: they were registered as sequential "Room 100"-"Room 153"
-- instead of the real room numbers (103, 201-215, 301-315, 401-415, 501-508).
--
-- Safe to re-run: the renames only apply while 'Room 100' still exists on the
-- branch, so on an already-fixed database this script is a no-op.
--
-- Usage:  mysql -u bnb_user -p bnb_management < fix_kapok_room_numbers.sql

START TRANSACTION;

SET @kapok := (SELECT id FROM bnb_branch WHERE UPPER(name) = 'KAPOK' LIMIT 1);

-- Step 1: park the wrongly-numbered rooms under temporary names so the new
-- names can't collide with old ones (e.g. Room 100 -> Room 103 while the old
-- Room 103 still exists). The self-join on 'Room 100' gates this to the
-- broken state only.
UPDATE bnb_room r
JOIN bnb_room marker
  ON marker.branch_id = r.branch_id
 AND marker.name = 'Room 100'
SET r.name = CONCAT('tmp_', r.name)
WHERE r.branch_id = @kapok
  AND r.name REGEXP '^Room 1[0-5][0-9]$';

-- Step 2: assign the real room numbers.
UPDATE bnb_room
SET name = CASE name
    WHEN 'tmp_Room 100' THEN 'Room 103'

    WHEN 'tmp_Room 101' THEN 'Room 201'
    WHEN 'tmp_Room 102' THEN 'Room 202'
    WHEN 'tmp_Room 103' THEN 'Room 203'
    WHEN 'tmp_Room 104' THEN 'Room 204'
    WHEN 'tmp_Room 105' THEN 'Room 205'
    WHEN 'tmp_Room 106' THEN 'Room 206'
    WHEN 'tmp_Room 107' THEN 'Room 207'
    WHEN 'tmp_Room 108' THEN 'Room 208'
    WHEN 'tmp_Room 109' THEN 'Room 209'
    WHEN 'tmp_Room 110' THEN 'Room 210'
    WHEN 'tmp_Room 111' THEN 'Room 211'
    WHEN 'tmp_Room 112' THEN 'Room 212'
    WHEN 'tmp_Room 113' THEN 'Room 213'
    WHEN 'tmp_Room 114' THEN 'Room 214'
    WHEN 'tmp_Room 115' THEN 'Room 215'

    WHEN 'tmp_Room 116' THEN 'Room 301'
    WHEN 'tmp_Room 117' THEN 'Room 302'
    WHEN 'tmp_Room 118' THEN 'Room 303'
    WHEN 'tmp_Room 119' THEN 'Room 304'
    WHEN 'tmp_Room 120' THEN 'Room 305'
    WHEN 'tmp_Room 121' THEN 'Room 306'
    WHEN 'tmp_Room 122' THEN 'Room 307'
    WHEN 'tmp_Room 123' THEN 'Room 308'
    WHEN 'tmp_Room 124' THEN 'Room 309'
    WHEN 'tmp_Room 125' THEN 'Room 310'
    WHEN 'tmp_Room 126' THEN 'Room 311'
    WHEN 'tmp_Room 127' THEN 'Room 312'
    WHEN 'tmp_Room 128' THEN 'Room 313'
    WHEN 'tmp_Room 129' THEN 'Room 314'
    WHEN 'tmp_Room 130' THEN 'Room 315'

    WHEN 'tmp_Room 131' THEN 'Room 401'
    WHEN 'tmp_Room 132' THEN 'Room 402'
    WHEN 'tmp_Room 133' THEN 'Room 403'
    WHEN 'tmp_Room 134' THEN 'Room 404'
    WHEN 'tmp_Room 135' THEN 'Room 405'
    WHEN 'tmp_Room 136' THEN 'Room 406'
    WHEN 'tmp_Room 137' THEN 'Room 407'
    WHEN 'tmp_Room 138' THEN 'Room 408'
    WHEN 'tmp_Room 139' THEN 'Room 409'
    WHEN 'tmp_Room 140' THEN 'Room 410'
    WHEN 'tmp_Room 141' THEN 'Room 411'
    WHEN 'tmp_Room 142' THEN 'Room 412'
    WHEN 'tmp_Room 143' THEN 'Room 413'
    WHEN 'tmp_Room 144' THEN 'Room 414'
    WHEN 'tmp_Room 145' THEN 'Room 415'

    WHEN 'tmp_Room 146' THEN 'Room 501'
    WHEN 'tmp_Room 147' THEN 'Room 502'
    WHEN 'tmp_Room 148' THEN 'Room 503'
    WHEN 'tmp_Room 149' THEN 'Room 504'
    WHEN 'tmp_Room 150' THEN 'Room 505'
    WHEN 'tmp_Room 151' THEN 'Room 506'
    WHEN 'tmp_Room 152' THEN 'Room 507'
    WHEN 'tmp_Room 153' THEN 'Room 508'

    ELSE name
  END,
  updated_at = NOW(6)
WHERE branch_id = @kapok
  AND name LIKE 'tmp\_Room %';

COMMIT;

-- Verify: should list 54 rooms - Room 103, 201-215, 301-315, 401-415, 501-508.
SELECT name, room_type, price
FROM bnb_room
WHERE branch_id = @kapok
ORDER BY CAST(SUBSTRING(name, 6) AS UNSIGNED);
