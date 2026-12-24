import { expect, test } from 'vitest';
import { categories, category, guessCategory } from './categories';

test('guesses a category from a title', () => {
  expect(['Cab to airport', 'Dinner at Toit', 'Chai', 'Petrol', 'Swiggy', 'Blinkit', 'July rent', 'Electricity bill', 'xyz', ''].map(guessCategory))
    .toEqual(['cab', 'food', 'chai', 'fuel', 'food', 'grocery', 'rent', 'utilities', 'other', 'other']);
});
test('does not match inside other words', () => {
  expect(guessCategory('Barber')).toBe('other');
  expect(guessCategory('Current event')).toBe('party');
});
test('an unknown category still shows as Other', () => {
  expect(category('constructor').name).toBe('Other');
  expect(categories()).toHaveLength(15);
});
