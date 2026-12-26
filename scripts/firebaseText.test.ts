import { expect, it } from 'vitest';
import { readFirebase, setLine } from './firebaseText';

const web = { apiKey: 'key-1', authDomain: 'demo.firebaseapp.com', projectId: 'demo', storageBucket: 'demo.firebasestorage.app', messagingSenderId: '123', appId: '1:123:web:abc' };

it('reads the block as Firebase shows it, and as JSON', () => {
  const shown = `// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
${Object.entries(web).map(([k, v]) => `  ${k}: "${v}",`).join('\n')}
  measurementId: "G-1"
};`;
  expect(readFirebase(shown)).toEqual(web);
  expect(readFirebase(JSON.stringify(web))).toEqual(web);
  expect(readFirebase(`FIREBASE_WEB_CONFIG=${JSON.stringify(web)}\n`)).toEqual(web);
  expect(readFirebase(shown.replace(/ {2}appId.*\n/, ''))).toBeNull();
});
it('changes only its own line', () => {
  expect(setLine('A=1\nX=\nB=2\n', 'X', '$&new')).toBe('A=1\nX=$&new\nB=2\n');
  expect(setLine('A=1', 'X', 'y')).toBe('A=1\nX=y\n');
  expect(setLine('', 'X', 'y')).toBe('X=y\n');
});
