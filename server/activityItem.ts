import type { ActivityItem } from '../shared/api';
import type { Row } from './db';

/** One row of the activity table, as the phone sees it. */
export const toActivityItem = (r: Row): ActivityItem => ({
  id: r.id, kind: r.kind, needsAction: r.needs_action && !r.done_at, by: r.by_person ?? undefined,
  billId: r.bill_id ?? undefined, paymentId: r.payment_id ?? undefined, groupId: r.group_id ?? undefined,
  data: r.data, at: +r.created_at, read: !!r.read_at,
});
