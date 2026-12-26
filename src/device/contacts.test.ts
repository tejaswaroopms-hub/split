import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('document', { addEventListener() {}, visibilityState: 'visible' });
const { fingerprint, readPeople, readVcf } = await import('./contacts');

const vcf = [
  'BEGIN:VCARD', 'VERSION:3.0', 'N:Iyer;Meera;;;', 'FN:Meera Iyer', 'item1.EMAIL;type=INTERNET;type=pref:Meera@Example.com', 'EMAIL;TYPE=WORK:meera.work@example.com', 'TEL;TYPE=CELL:+91 98765 43210',
  'NOTE:a long note that goes', ' on over two lines EMAIL:fake@example.com', 'END:VCARD',
  'BEGIN:VCARD', 'VERSION:2.1', 'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=E0=A4=B0=E0=A4=B5=E0=A4=BF;=', '=E0=A4=95=E0=A5=81;;;', 'TEL;CELL:9000000001', 'END:VCARD',
  'BEGIN:VCARD', 'VERSION:4.0', 'FN:Shah\\, Asha', 'EMAIL:asha', ' @example.com', 'TEL;VALUE=uri:tel:+919000000002', 'END:VCARD',
  'BEGIN:VCARD', 'VERSION:3.0', 'N:;Only Name;;;', 'END:VCARD',
  'BEGIN:VCARD', 'VERSION:3.0', 'FN:Shop', 'EMAIL:no-reply@shop.example', 'END:VCARD',
  'BEGIN:VCARD', 'FN:Meera again', 'EMAIL:meera@example.com', 'EMAIL:meera.new@example.com', 'END:VCARD',
].join('\r\n');

describe('contact files', () => {
  const list = readVcf(vcf);
  it('reads names, several emails and phones, and joins repeats', () => {
    expect(list.find(c => c.email === 'meera@example.com')).toEqual({ name: 'Meera Iyer', email: 'meera@example.com', emails: ['meera@example.com', 'meera.work@example.com', 'meera.new@example.com'], phone: '+91 98765 43210' });
  });
  it('joins folded lines and undoes escapes', () => {
    expect(list.find(c => c.email === 'asha@example.com')).toMatchObject({ name: 'Shah, Asha', phone: '+919000000002' });
  });
  it('reads quoted-printable names from old phones', () => {
    expect(list.find(c => c.phone === '9000000001')?.name).toBe('कु रवि');
  });
  it('leaves out robots and people with no way to reach them', () => {
    expect(list).toHaveLength(3);
  });
  it('survives rubbish', () => {
    for (const s of ['', 'hello', 'BEGIN:VCARD', 'END:VCARD', 'BEGIN:VCARD\nEMAIL:a@b.c\n']) expect(readVcf(s)).toEqual([]);
    expect(readVcf('BEGIN:VCARD\rFN:Old Mac\rEMAIL:a@b.co\rEND:VCARD\r')).toHaveLength(1);
  });
});

it('tidies Google contacts and leaves you out', () => {
  expect(readPeople([
    { names: [{ displayName: 'Me' }], emailAddresses: [{ value: 'ME@example.com' }] },
    { emailAddresses: [{ value: 'ravi@example.com' }] },
    { names: [{ displayName: 'Bala' }], phoneNumbers: [{ value: '90000 00003', canonicalForm: '+919000000003' }] },
    { names: [{ displayName: 'Nobody' }] },
  ], 'me@example.com')).toEqual([{ name: 'Bala', email: undefined, phone: '+919000000003' }, { name: 'ravi', email: 'ravi@example.com', emails: ['ravi@example.com'], phone: undefined }]);
});

it('makes the same fingerprint as the server', async () => {
  const { emailHash } = await import('../../server/ids');
  expect(await fingerprint('  Asha@Example.com ')).toBe(emailHash('asha@example.com'));
});
