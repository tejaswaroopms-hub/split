import { describe, expect, it } from 'vitest';
import { amountInWords, findDate, findPayee, findRef, looksUnfinished, readFacts } from './parse';

const gpay = `To TOIT BREWPUB
+91 98765 43210
32,400
Dinner
Completed
24 Oct 2026, 9:32 pm
UPI transaction ID
629712345678
To: TOIT BREWPUB
From: ASHA S (HDFC Bank)`;

const phonepe = `Transaction Successful
09:14 am on 02 Dec 2026
Paid to
Ravi Kumar 450
ravi.k@ybl
Transaction ID
T2612020914123456789012
UTR: 633698765432`;

describe('receipt text', () => {
  it('trusts the ₹ reading over the misread page text', () => {
    expect(readFacts(gpay, [240000])).toMatchObject({
      amount: 240000, date: '2026-10-24', ref: '629712345678', payee: { name: 'Toit Brewpub', direction: 'sent' }, sure: false,
    });
  });
  it('offers the shorter amount when no ₹ was found', () => {
    const f = readFacts(gpay);
    expect(f.amount).toBe(3240000);
    expect(f.others).toContain(240000);
    expect(f.sure).toBe(false);
  });
  it('is sure when the amount appears twice', () => {
    expect(readFacts(phonepe, [45000, 45000])).toMatchObject({ amount: 45000, sure: true, payee: { name: 'Ravi Kumar' }, ref: '633698765432', date: '2026-12-02' });
  });
  it('reads amounts in words', () => {
    expect(amountInWords('Rupees One Thousand Two Hundred Fifty and Fifty Paise Only')).toBe(125050);
    expect(amountInWords('Rupees Two Lakh Thirty Thousand Four Hundred and Five Only')).toBe(23040500);
    expect(amountInWords('Rupees Some Thing Only')).toBeNull();
  });
  it('knows money in from money out', () => {
    expect(findPayee('From Meera Iyer\n12,000\nCompleted')).toEqual({ name: 'Meera Iyer', direction: 'received' });
    expect(findPayee('Received from\nRavi')).toEqual({ name: 'Ravi', direction: 'received' });
  });
  it('reads common dates and rejects impossible ones', () => {
    expect(findDate('Dec 1, 2026')).toBe('2026-12-01');
    expect(findDate('01/12/2026')).toBe('2026-12-01');
    expect(findDate('31 Feb 2026')).toBeNull();
  });
  it('does not use a phone number as a reference', () => {
    expect(findRef('+919876543210')).toBeNull();
  });
  it('warns about failed payments', () => {
    expect(looksUnfinished('Payment failed')).toBe(true);
    expect(looksUnfinished('Completed')).toBe(false);
  });
});
