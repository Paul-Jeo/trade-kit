import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PHONE_TIMEZONE_TABLE,
  formatCustomerLocalTime,
  resolveCustomerLocalTimeForChat,
  resolvePhoneTimezone,
} from './chat-phone-tz.ts';

test('PHONE_TIMEZONE_TABLE covers 35+ foreign trade countries with valid IANA timezones', () => {
  assert.ok(PHONE_TIMEZONE_TABLE.length >= 38);
  const requiredDialCodes = [
    '63', '84', '1', '44', '49', '33', '34', '39', '31', '48', '7',
    '81', '82', '66', '62', '60', '65', '91', '92', '880', '971', '966',
    '90', '20', '27', '234', '254', '61', '64', '55', '52', '57', '56',
    '51', '54', '86', '852', '886',
  ];
  const tableCodes = new Set(PHONE_TIMEZONE_TABLE.map(entry => entry.dialCode));
  for (const code of requiredDialCodes) {
    assert.ok(tableCodes.has(code), `missing required dialCode +${code}`);
  }
  const sampleNow = new Date('2026-12-17T01:09:00Z');
  for (const entry of PHONE_TIMEZONE_TABLE) {
    const sampleSubscriber =
      entry.dialCode === '1'
        ? '4155552398'
        : entry.dialCode === '86'
          ? '13800138000'
          : entry.dialCode === '7'
            ? '9123456789'
            : '912345678';
    const formatted = formatCustomerLocalTime(`+${entry.dialCode}${sampleSubscriber}`, sampleNow);
    assert.ok(formatted, `failed to format timezone for ${entry.country} (${entry.timeZone})`);
    assert.equal(formatted.country, entry.country);
  }
});

test('resolvePhoneTimezone handles +, 00, valid WhatsApp phone JIDs, and assumeInternational', () => {
  assert.equal(resolvePhoneTimezone('+63 948 364 9939')?.country, '菲律宾');
  assert.equal(resolvePhoneTimezone('+86 138 0013 8000')?.country, '中国');
  assert.equal(resolvePhoneTimezone('0084 908 123 456')?.country, '越南');
  assert.equal(resolvePhoneTimezone('0084-900-000-001')?.country, '越南');
  assert.equal(resolvePhoneTimezone('639483649939@c.us')?.country, '菲律宾');
  assert.equal(resolvePhoneTimezone('8619803844898@s.whatsapp.net')?.country, '中国');
  assert.equal(resolvePhoneTimezone('85291234567@c.us')?.country, '中国香港');
  assert.equal(resolvePhoneTimezone('+880 1712 345678')?.country, '孟加拉');
  assert.equal(resolvePhoneTimezone('+886 912 345 678')?.country, '中国台湾');
  assert.equal(resolvePhoneTimezone('+1 (415) 555-2398')?.country, '美加');
  assert.equal(resolvePhoneTimezone('+971 50 123 4567')?.country, '阿联酋');
  assert.equal(
    resolvePhoneTimezone('639483649939', {assumeInternational: true})?.country,
    '菲律宾',
  );
});

test('B8: resolvePhoneTimezone rejects bare local numbers, non-phone strings, and @lid/@g.us/@broadcast/@newsletter JIDs', () => {
  const rejected = [
    '',
    '   ',
    '13800138000',
    '12345678',
    'not-a-phone-8613800138000oops',
    '+86-13800138000abc',
    '639483649939@lid',
    '120363123456789@g.us',
    '120363042312345678@g.us',
    '639483649939@broadcast',
    '120363123456789@newsletter',
    'foo@example.com',
    '0912345678',
    '+86 123',
    '+1 123 456 7890', // invalid NANP area code starting with 1
    '+1 415 555 239', // invalid NANP length
    '+999 123456789',
    '12345678901234567890',
  ];
  for (const input of rejected) {
    assert.equal(resolvePhoneTimezone(input), null, `expected null for "${input}"`);
  }
  assert.equal(resolvePhoneTimezone(null), null);
  assert.equal(resolvePhoneTimezone(undefined), null);
  // Even with assumeInternational=true, non-phone strings and non-phone JIDs are rejected
  assert.equal(
    resolvePhoneTimezone('not-a-phone-8613800138000oops', {assumeInternational: true}),
    null,
  );
  assert.equal(resolvePhoneTimezone('639483649939@lid', {assumeInternational: true}), null);
  assert.equal(resolvePhoneTimezone('120363123456789@g.us', {assumeInternational: true}), null);
  assert.equal(resolvePhoneTimezone('12345678', {assumeInternational: true}), null);
});

test('B8: resolveCustomerLocalTimeForChat blocks groups and never parses @lid or bare local CRM phone', () => {
  const utcTime = new Date('2026-12-17T01:09:00Z');
  // Group chat always returns null even if phone/JID has digits
  assert.equal(
    resolveCustomerLocalTimeForChat(
      {
        isGroup: true,
        peerPhone: '',
        peerJid: '120363123456789@g.us',
        customerPhone: '+63 948 364 9939',
      },
      utcTime,
    ),
    null,
  );
  // @lid without peerPhone returns null
  assert.equal(
    resolveCustomerLocalTimeForChat(
      {
        isGroup: false,
        peerPhone: '',
        peerJid: '639483649939@lid',
        customerPhone: '13800138000',
      },
      utcTime,
    ),
    null,
  );
  // Valid WhatsApp peerPhone without '+' resolves via assumeInternational
  assert.equal(
    resolveCustomerLocalTimeForChat(
      {
        isGroup: false,
        peerPhone: '639483649939',
        peerJid: '639483649939@lid',
      },
      utcTime,
    )?.country,
    '菲律宾',
  );
  // Valid WhatsApp @s.whatsapp.net JID resolves when peerPhone is empty
  assert.equal(
    resolveCustomerLocalTimeForChat(
      {
        isGroup: false,
        peerPhone: '',
        peerJid: '639483649939@s.whatsapp.net',
      },
      utcTime,
    )?.country,
    '菲律宾',
  );
  // Explicit international CRM phone works when peerPhone/peerJid unavailable
  assert.equal(
    resolveCustomerLocalTimeForChat(
      {
        isGroup: false,
        peerPhone: '',
        peerJid: '',
        customerPhone: '+84 908 123 456',
      },
      utcTime,
    )?.country,
    '越南',
  );
  // Zalo peerJid is never parsed as a phone number, but linked CRM customerPhone still resolves
  assert.equal(resolvePhoneTimezone('zalo:84908123456'), null);
  assert.equal(resolvePhoneTimezone('zalo:84908123456', {assumeInternational: true}), null);
  assert.equal(
    resolveCustomerLocalTimeForChat(
      {
        isGroup: false,
        peerPhone: '',
        peerJid: 'zalo:84908123456',
      },
      utcTime,
    ),
    null,
  );
  assert.equal(
    resolveCustomerLocalTimeForChat(
      {
        isGroup: false,
        peerPhone: '',
        peerJid: 'zalo:84908123456',
        customerPhone: '+84 908 123 456',
      },
      utcTime,
    )?.country,
    '越南',
  );
});

test('formatCustomerLocalTime renders accurate local day, 24h time, weekday, and daytime state', () => {
  const utcTime = new Date('2026-12-17T01:09:00Z');
  const ph = formatCustomerLocalTime('+63 948 364 9939', utcTime);
  assert.ok(ph);
  assert.equal(ph.country, '菲律宾');
  assert.equal(ph.dayLabel, '17日');
  assert.equal(ph.timeLabel, '09:09');
  assert.equal(ph.weekdayLabel, '周四');
  assert.equal(ph.fullLabel, '17日 09:09 周四 · 菲律宾');
  assert.equal(ph.compactLabel, '菲律宾 09:09');
  assert.equal(ph.isDaytime, true);

  const us = formatCustomerLocalTime('+1 415 555 2398', utcTime);
  assert.ok(us);
  assert.equal(us.country, '美加');
  assert.equal(us.dayLabel, '16日');
  assert.equal(us.timeLabel, '20:09');
  assert.equal(us.weekdayLabel, '周三');
  assert.equal(us.fullLabel, '16日 20:09 周三 · 美加');
  assert.equal(us.compactLabel, '美加 20:09');
  assert.equal(us.isDaytime, false);

  assert.equal(formatCustomerLocalTime('+63 948 364 9939', new Date('invalid')), null);
});

test('Meta Business peerJid keys never resolve as phone timezones while CRM customerPhone fallback works', () => {
  const utcTime = new Date('2026-12-17T01:09:00Z');
  assert.equal(resolvePhoneTimezone('meta:100001234567890_84908123456'), null);
  assert.equal(resolvePhoneTimezone('meta:84908123456', {assumeInternational: true}), null);
  assert.equal(
    resolveCustomerLocalTimeForChat(
      {
        isGroup: false,
        peerPhone: '',
        peerJid: 'meta:100001234567890_639483649939',
      },
      utcTime,
    ),
    null,
  );
  assert.equal(
    resolveCustomerLocalTimeForChat(
      {
        isGroup: false,
        peerPhone: '',
        peerJid: 'meta:100001234567890_639483649939',
        customerPhone: '+84 908 123 456',
      },
      utcTime,
    )?.country,
    '越南',
  );
});
