-- Rows written by the scan's bulk upsert took "createdAt" from the column
-- default, CURRENT_TIMESTAMP: "YYYY-MM-DD HH:MM:SS" in UTC with no zone, which
-- raw query results read as local time. Rewrite them in the format Prisma
-- writes ("YYYY-MM-DDTHH:MM:SS.SSS+00:00"); the scan now writes that itself.
-- A value strftime cannot read is left as it is rather than nulled.
UPDATE "Image"
SET "createdAt" = strftime('%Y-%m-%dT%H:%M:%f', "createdAt") || '+00:00'
WHERE typeof("createdAt") = 'text'
  AND "createdAt" NOT LIKE '%T%'
  AND strftime('%Y-%m-%dT%H:%M:%f', "createdAt") IS NOT NULL;
