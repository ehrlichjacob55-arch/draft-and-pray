/** A9 (docs/design/10 §3): the audit log, newest first, one page at a time. */
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { Dynamo } from "../client";
import { parseItem, type AuditItem } from "../items";
import { seasonPk, skPrefix } from "../keys";

export interface AuditPage {
  events: AuditItem[];
  /** The key to resume after (opaque to callers); null on the last page. */
  nextKey: { pk: string; sk: string } | null;
}

/**
 * `Query begins_with(sk, "AUDIT#")` with `ScanIndexForward=false`. `after` is a previous page's
 * `nextKey`; it must belong to this season's audit items (anything else is `invalid_cursor`).
 * Reads one extra item to know whether another page exists.
 */
export async function listAuditPage(
  db: Dynamo,
  seasonId: string,
  opts: { limit: number; after?: { pk: string; sk: string } },
): Promise<AuditPage> {
  const pk = seasonPk(seasonId);
  if (opts.after && (opts.after.pk !== pk || !opts.after.sk.startsWith(skPrefix.audit)))
    throw new Error("invalid_cursor");
  const res = await db.doc.send(
    new QueryCommand({
      TableName: db.tableName,
      KeyConditionExpression: "pk = :pk AND begins_with(sk, :p)",
      ExpressionAttributeValues: { ":pk": pk, ":p": skPrefix.audit },
      ScanIndexForward: false,
      Limit: opts.limit + 1,
      ...(opts.after ? { ExclusiveStartKey: opts.after } : {}),
      ConsistentRead: true,
    }),
  );
  const items = (res.Items ?? []).map((r) => parseItem(r));
  const events = items.filter((i): i is AuditItem => i.type === "Audit");
  const more = events.length > opts.limit;
  const page = events.slice(0, opts.limit);
  const last = page[page.length - 1];
  return { events: page, nextKey: more && last ? { pk: last.pk, sk: last.sk } : null };
}
