#!/usr/bin/env node
// Real probe of the four social/search actors that were verified on the Store
// but never run. Dumps raw results first so the mapper is written against real
// field names instead of guesses.
//
//   node tools/lead-hunt/apify-extra.mjs --city "Ho Chi Minh City" --country VN

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runActor } from './apify.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const today = new Date().toISOString().slice(0, 10);
const OUT = path.join(ROOT, '.work', 'lead-hunt', today);

const argValue = (args, name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const args = process.argv.slice(2);
const city = argValue(args, 'city', 'Ho Chi Minh City');
const country = argValue(args, 'country', 'VN');
const perQuery = Number(argValue(args, 'per-query', '10'));

mkdirSync(OUT, { recursive: true });

const queries = [
  `site:linkedin.com/company "freight forwarder" ${city} ${country}`,
  `site:facebook.com "freight forwarder" ${city} ${country}`,
  `site:instagram.com "freight forwarder" ${city}`,
];

console.log('--- 1/4 Google Search Results Scraper');
const search = await runActor('apify/google-search-scraper', {
  queries: queries.join('\n'),
  maxPagesPerQuery: 1,
  resultsPerPage: perQuery,
  languageCode: 'en',
  countryCode: country.toLowerCase(),
});
writeFileSync(path.join(OUT, 'extra-search.json'), JSON.stringify(search.items, null, 1));
const organic = search.items.flatMap(item => (item.organicResults ?? []).map(row => ({ ...row, query: item.searchQuery })));
console.log('  queries', search.items.length, 'organic results', organic.length, 'usd', search.usageUsd?.toFixed(4));
if (organic[0]) console.log('  result keys:', Object.keys(organic[0]).join(','));

const linkedin = [...new Set(organic.map(row => row.url ?? '').filter(url => /linkedin\.com\/company\//i.test(url)))].slice(0, 8);
const facebook = [...new Set(organic.map(row => row.url ?? '').filter(url => /facebook\.com\//i.test(url)))].slice(0, 5);
const instagram = [...new Set(organic.map(row => row.url ?? '').filter(url => /instagram\.com\//i.test(url)))].slice(0, 5);
console.log(`  urls -> linkedin ${linkedin.length}, facebook ${facebook.length}, instagram ${instagram.length}`);

if (linkedin.length) {
  console.log('--- 2/4 LinkedIn Company Scraper');
  const li = await runActor('logical_scrapers/linkedin-company-scraper', { companyUrls: linkedin.map(url => ({ url })) });
  writeFileSync(path.join(OUT, 'extra-linkedin.json'), JSON.stringify(li.items, null, 1));
  console.log('  companies', li.items.length, 'usd', li.usageUsd?.toFixed(4));
  if (li.items[0]) console.log('  item keys:', Object.keys(li.items[0]).join(','));
}

if (facebook.length) {
  console.log('--- 3/4 Facebook Pages Scraper');
  const fb = await runActor('apify/facebook-pages-scraper', { startUrls: facebook.map(url => ({ url })) });
  writeFileSync(path.join(OUT, 'extra-facebook.json'), JSON.stringify(fb.items, null, 1));
  console.log('  pages', fb.items.length, 'usd', fb.usageUsd?.toFixed(4));
  if (fb.items[0]) console.log('  item keys:', Object.keys(fb.items[0]).join(','));
}

if (instagram.length) {
  console.log('--- 4/4 Instagram Scraper');
  const ig = await runActor('apify/instagram-scraper', { directUrls: instagram, resultsType: 'details', resultsLimit: 5 });
  writeFileSync(path.join(OUT, 'extra-instagram.json'), JSON.stringify(ig.items, null, 1));
  console.log('  profiles', ig.items.length, 'usd', ig.usageUsd?.toFixed(4));
  if (ig.items[0]) console.log('  item keys:', Object.keys(ig.items[0]).join(','));
}

console.log('raw dumps ->', OUT);
