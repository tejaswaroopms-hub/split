import type { GroupType } from '../../shared/api';
import type { IconName } from './base';
import type { D3Name } from './d3';

const CATEGORIES: Record<string, { name: string; icon: IconName; words: RegExp }> = {
  food: { name: 'Food', icon: 'food', words: /lunch|dinner|breakfast|brunch|restaurant|pizza|biryani|swiggy|zomato|food|snack|\bbar\b|brew|kitchen|dosa/i },
  chai: { name: 'Chai & coffee', icon: 'chai', words: /chai|\btea\b|coffee|cafe|starbucks|blue tokai/i },
  travel: { name: 'Travel', icon: 'travel', words: /flight|train|hotel|villa|\btrip|irctc|indigo|resort|hostel|airbnb|\boyo\b|airport|\bbus\b|\btoll|scooter|\bbike/i },
  fuel: { name: 'Fuel', icon: 'fuel', words: /petrol|diesel|fuel|\bcng\b|indian oil|hpcl|bpcl/i },
  rent: { name: 'Rent', icon: 'rent', words: /\brent\b|deposit|maintenance|society/i },
  utilities: { name: 'Utilities', icon: 'utilities', words: /electric|power|water|\bgas\b|recharge|\bbill\b|\bjio\b|airtel|bescom/i },
  wifi: { name: 'Wi-Fi', icon: 'wifi', words: /wi-?fi|internet|broadband|\bact fibernet|jiofiber/i },
  shopping: { name: 'Shopping', icon: 'shopping', words: /amazon|flipkart|myntra|shopping|clothes|shoes|ikea|decathlon/i },
  fun: { name: 'Entertainment', icon: 'fun', words: /movie|cinema|\bpvr\b|inox|netflix|spotify|\bgames?\b|concert|bowling|ticket/i },
  medical: { name: 'Medical', icon: 'medical', words: /doctor|hospital|clinic|pharmacy|medicine|medical|apollo|dentist/i },
  grocery: { name: 'Groceries', icon: 'grocery', words: /grocer|vegetable|fruit|milk|blinkit|zepto|bigbasket|dmart|supermarket|kirana|\bstores?\b|instamart/i },
  cab: { name: 'Cabs', icon: 'cab', words: /\bcab|taxi|\buber|\bola\b|rapido|\bauto\b|namma yatri/i },
  gift: { name: 'Gifts', icon: 'gift', words: /gift|birthday|\bpresent|flowers/i },
  party: { name: 'Events', icon: 'party', words: /party|wedding|event|decor|festival|diwali|\bholi\b/i },
  other: { name: 'Other', icon: 'other', words: /$^/ },
};
export interface Category { id: string; name: string; icon: IconName }

export const categories = (): Category[] => Object.keys(CATEGORIES).map(category);
export const category = (id: string): Category => { const c = Object.hasOwn(CATEGORIES, id) ? CATEGORIES[id] : CATEGORIES.other; return { id, name: c.name, icon: c.icon }; };

const ORDER = ['cab', 'fuel', 'wifi', 'grocery', 'chai', 'food', 'rent', 'travel', 'fun', 'gift', 'party', 'medical', 'shopping', 'utilities'];
/** A simple word match. The person can always change it. */
export const guessCategory = (title: string): string => ORDER.find(id => CATEGORIES[id].words.test(title)) ?? 'other';

export const GROUP_TYPES: { id: GroupType; label: string; icon: IconName; d3: D3Name }[] = [
  { id: 'travel', label: 'Trip', icon: 'travel', d3: 'trip' },
  { id: 'home', label: 'Home', icon: 'home', d3: 'group' },
  { id: 'party', label: 'Party', icon: 'party', d3: 'gift' },
  { id: 'work', label: 'Work', icon: 'template', d3: 'wallet' },
  { id: 'other', label: 'Other', icon: 'users', d3: 'friends' },
];
export const groupType = (id: string) => GROUP_TYPES.find(t => t.id === id) ?? GROUP_TYPES[4];
