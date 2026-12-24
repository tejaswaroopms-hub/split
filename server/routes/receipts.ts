import { change } from '../change';
import { db, type Db } from '../db';
import { Fail, invalid, notFound } from '../errors';
import { putFile, readFile, removeFile } from '../files';
import { isId, newId } from '../ids';
import { get, post, type Route } from '../router';

const MAX = 400_000;
const A_DAY = 60;
/** The free plan allows 2,000 uploads a month. The nightly backup needs some of them. */
const A_MONTH = 1800;

/** What the file really is, from its first bytes. The name and type a phone sends prove nothing. */
export function imageType(b: Uint8Array): { mime: string; ending: string } | null {
  const has = (at: number, ...v: number[]) => v.every((x, i) => b[at + i] === x);
  if (has(0, 0xff, 0xd8, 0xff)) return { mime: 'image/jpeg', ending: 'jpg' };
  if (has(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { mime: 'image/png', ending: 'png' };
  if (has(0, 0x52, 0x49, 0x46, 0x46) && has(8, 0x57, 0x45, 0x42, 0x50)) return { mime: 'image/webp', ending: 'webp' };
  return null;
}

/** Reads the body, but stops as soon as it is too large. */
async function bodyOf(req: Request): Promise<Uint8Array> {
  const tooBig = () => invalid('This image is too large. Choose a smaller one', 'receipt');
  if (Number(req.headers.get('content-length') ?? 0) > MAX) throw tooBig();
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > MAX) { await reader.cancel().catch(() => {}); throw tooBig(); }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

/** Only people on the bill, the two people of the payment, or whoever uploaded it while it belongs to nothing. Group members do not count. */
export async function canSeeReceipt(q: Db, personId: string, receiptId: string): Promise<{ path: string; mime: string } | null> {
  if (!isId(receiptId)) return null;
  return (await q.one(
    `select path, mime from receipts r where r.id = $1 and r.removed_at is null and case
       when r.bill_id is null and r.payment_id is null then r.uploaded_by = $2
       else exists (select 1 from bill_payers x where x.bill_id = r.bill_id and x.person_id = $2)
         or exists (select 1 from bill_shares x where x.bill_id = r.bill_id and x.person_id = $2)
         or exists (select 1 from payments p where p.id = r.payment_id and $2 in (p.from_person, p.to_person)) end`,
    [receiptId, personId],
  )) as { path: string; mime: string } | null;
}

/** Shows a private image and nothing else, even if someone managed to hide a page inside it. */
export async function imageResponse(r: { path: string; mime: string }): Promise<Response> {
  const body = await readFile(r.path);
  if (!body) throw notFound();
  return new Response(body, {
    headers: {
      'content-type': r.mime, 'content-disposition': 'inline; filename="receipt"', 'cache-control': 'private, max-age=300', vary: 'cookie',
      'content-security-policy': "default-src 'none'; sandbox", 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin',
    },
  });
}

/** Refuses when this person, or everyone together, has used up the images. */
async function room(q: Db, me: string) {
  const n = await q.one(
    `select count(*) filter (where uploaded_by = $1 and created_at > now() - interval '1 day') as mine, count(*) filter (where created_at >= date_trunc('month', now())) as all_month
     from receipts where created_at > now() - interval '32 days'`, [me]);
  if (n!.mine >= A_DAY) throw new Fail('too-many', 'You have added many receipt images today. You can still save the bill without the image', { field: 'receipt' });
  if (n!.all_month >= A_MONTH) throw new Fail('too-many', 'No more receipt images can be kept this month. You can still save the bill without the image', { field: 'receipt' });
}

export const routes: Route[] = [
  post('/receipts', { raw: true, perMinute: 20 }, async ctx => {
    const me = ctx.me.personId;
    const changeId = ctx.req.headers.get('x-change-id') ?? '';
    if (!isId(changeId)) throw invalid('The change ID is missing');
    const ref = ctx.req.headers.get('x-upi-ref');
    if (ref && !/^\d{12}$/.test(ref)) throw invalid('A UPI reference has 12 digits', 'upiRef');
    const bytes = await bodyOf(ctx.req);
    const type = imageType(bytes);
    if (!type) throw invalid('Only JPG, PNG and WebP images can be kept', 'receipt');

    // Already saved by an earlier try: give the same answer without storing the image again.
    if (await db.one('select 1 from changes where id = $1', [changeId])) return change(me, changeId, async () => { throw new Fail('server', 'Try again'); });
    await room(db, me);
    const path = await putFile('receipts', bytes, type.mime, type.ending);
    let used = false;
    try {
      return await change(me, changeId, async tx => {
        // Counted one at a time, so many uploads at once cannot pass the limits.
        await tx.q("select pg_advisory_xact_lock(hashtextextended('receipt-uploads', 0))");
        await room(tx, me);
        const id = newId();
        await tx.q('insert into receipts (id, uploaded_by, path, mime, bytes, upi_ref) values ($1, $2, $3, $4, $5, $6)', [id, me, path, type.mime, bytes.length, ref]);
        used = true;
        return { id };
      });
    } catch (e) {
      used = false;
      throw e;
    } finally {
      // Do not leave an image behind that nothing points to. If the save did go through after all, keep it.
      if (!used && !(await db.one('select 1 from receipts where path = $1', [path]).catch(() => true))) await removeFile(path).catch(() => {});
    }
  }),

  get('/receipts/:id', { perMinute: 240 }, async ctx => {
    const r = await canSeeReceipt(db, ctx.me.personId, ctx.params.id);
    if (!r) throw notFound();
    return imageResponse(r);
  }),
];
