import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  I18N_DICTIONARIES,
  I18N_KEYS,
  LOCALE_STORAGE_KEY,
  LOCALES,
  detectLocale,
  normalizeLocale,
  resolveLocale,
  setDocumentLocale,
  t,
} from './i18n.js';

test('i18n locale detection: ru* -> ru, otherwise en; garbage safe', () => {
  assert.deepEqual([...LOCALES], ['en', 'ru']);
  assert.equal(detectLocale('ru'), 'ru');
  assert.equal(detectLocale('ru-RU'), 'ru');
  assert.equal(detectLocale('ru_BY'), 'ru');
  assert.equal(detectLocale('en-US'), 'en');
  assert.equal(detectLocale('de-DE'), 'en');
  assert.equal(detectLocale(''), 'en');
  assert.equal(detectLocale(null), 'en');
  assert.equal(detectLocale(42), 'en');
  assert.equal(normalizeLocale('RU'), 'ru');
  assert.equal(normalizeLocale('en'), 'en');
  assert.equal(normalizeLocale('xx'), '');
  assert.equal(normalizeLocale(null), '');
  assert.equal(LOCALE_STORAGE_KEY, 'rustdroid.trends.lang');
});

test('i18n locale resolution: manual override wins, garbage falls back to navigator', () => {
  assert.equal(resolveLocale({ stored: 'en', navigatorLanguage: 'ru-RU' }), 'en');
  assert.equal(resolveLocale({ stored: 'ru', navigatorLanguage: 'en-US' }), 'ru');
  assert.equal(resolveLocale({ stored: '', navigatorLanguage: 'ru-RU' }), 'ru');
  assert.equal(resolveLocale({ stored: 'bogus', navigatorLanguage: 'en-US' }), 'en');
  assert.equal(resolveLocale({}), 'en');
});

test('i18n dictionaries: en and ru keys match, no missing translations, values non-empty', () => {
  const en = Object.keys(I18N_DICTIONARIES.en).sort();
  const ru = Object.keys(I18N_DICTIONARIES.ru).sort();
  assert.deepEqual(en, ru);
  assert.deepEqual(I18N_KEYS, Object.freeze(en));
  for (const locale of LOCALES) {
    for (const key of en) {
      const value = I18N_DICTIONARIES[locale][key];
      assert.equal(typeof value, 'string', `${locale}.${key}`);
      assert.ok(value.trim().length > 0, `${locale}.${key} empty`);
    }
  }
  assert.notEqual(I18N_DICTIONARIES.en['common.filter'], I18N_DICTIONARIES.ru['common.filter']);
  assert.equal(I18N_DICTIONARIES.en['common.filter'], 'FILTER');
});

test('i18n t(): interpolation, fallback en, missing key safe, bad inputs never throw', () => {
  assert.equal(t('en', 'common.likeAriaCount', { count: '1.2K' }), 'Like, 1.2K');
  assert.equal(t('ru', 'common.likeAriaCount', { count: '1.2K' }), 'Нравится, 1.2K');
  assert.equal(t('en', 'notif.likeFailed', { code: 'E_HTTP_403' }), 'LIKE FAILED // E_HTTP_403');
  assert.equal(t('ru', 'notif.likeFailed', { code: 'E_HTTP_403' }), 'ОШИБКА ЛАЙКА // E_HTTP_403'); // code untouched
  // missing interpolation var keeps placeholder
  assert.equal(t('en', 'common.trendingPos', { pos: 3 }), 'Trending #3: {name}');
  // missing key returns key; en dictionary is fallback for unknown locale
  assert.equal(t('en', 'missing.key'), 'missing.key');
  assert.equal(t('ru', 'missing.key'), 'missing.key');
  assert.equal(t('xx', 'common.filter'), 'FILTER');
  assert.equal(t(null, 'common.filter'), 'FILTER');
  assert.equal(t('ru', null), '');
  assert.equal(t('ru', 'common.filter', null), 'ФИЛЬТР');
  assert.equal(t('ru', 'common.filter', 'bad'), 'ФИЛЬТР');
  assert.equal(t('ru', 'common.trendingPos', { pos: 1, name: null }), 'Тренд #1: {name}');
});

test('i18n setDocumentLocale updates html lang safely and guards missing document', () => {
  const doc = { documentElement: { lang: 'en' } };
  assert.equal(setDocumentLocale('ru', doc), 'ru');
  assert.equal(doc.documentElement.lang, 'ru');
  assert.equal(setDocumentLocale('bogus', doc), 'en');
  assert.equal(doc.documentElement.lang, 'en');
  assert.equal(setDocumentLocale('ru', null), 'ru');
  const broken = { get documentElement() { throw new Error('blocked'); } };
  assert.equal(setDocumentLocale('en', broken), 'en');
});

test('screen wires locale state, manual INFO switch, html lang and storage; content lang filter stays separate', () => {
  const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /resolveLocale\(\{[\s\S]*?stored: readStorage\(LOCALE_STORAGE_KEY, ''\)/);
  assert.match(screen, /setDocumentLocale\(safe\)/);
  assert.match(screen, /writeStorage\(LOCALE_STORAGE_KEY, safe\)/);
  assert.match(screen, /setDocumentLocale\(locale\)/);
  assert.match(screen, /<InfoSheet[\s\S]*?locale=\{locale\}[\s\S]*?onLocale=\{handleLocale\}/);
  assert.match(screen, /aria-pressed=\{locale === option\}[\s\S]*?onClick=\{\(\) => onLocale\?\.\(option\)\}/);
  // content-language filter is a separate server query param
  assert.match(screen, /LANG_STORAGE_KEY/);
  assert.match(screen, /safeLang\(lang\)/);
});
