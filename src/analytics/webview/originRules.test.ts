import vm from 'vm';
import {
  isValidOriginRule,
  originMatches,
  ORIGIN_MATCHER_JS,
} from './originRules';
import { normalizeOrigin } from './webViewBridge';

// Shared origin-rule vectors, verbatim from the iOS SDK's OriginRulesTests so
// all three bridges agree on what a rule means. Every match case runs through
// both the SDK matcher and the in-page JS port.

const VALID_RULES = [
  'https://www.example.com',
  'https://example.com:8443',
  'http://localhost:3000',
  'http://[::1]:3000',
  'https://*.example.com',
  'https://*.uat.example.dev',
  'https://*.example.com:8443',
  'https://*.example.co.uk',
  'https://*.xn--bcher-kva.de', // punycode domain
  'https://example.com:65535',
];

const INVALID_RULES = [
  '*',
  'https://*',
  'https://*.com', // whole TLD
  'http://*.localhost', // single label after *.
  'https://*.0.0.1', // IP range
  'https://www.*', // wildcard TLD
  'https://www.*.com', // wildcard not in the leading label
  'https://a.*.example.com',
  'https://*example.com', // no label boundary
  'https://**.example.com',
  '*.example.com', // no scheme
  'https://*.example.com/', // trailing slash
  'https://*.example.com/path',
  'ftp://*.example.com',
  'https://www.example.com/',
  'www.example.com',
  'https://*.example.com:0443', // leading-zero port: would never match
  'https://www.example.com:0443',
  'https://example.com:0',
  'https://*.bücher.de', // non-ASCII: use punycode
  'https://bücher.de',
];

const MATCH_CASES: [string[], string, boolean][] = [
  // exact rules
  [['https://www.example.com'], 'https://www.example.com', true],
  [['https://www.example.com'], 'https://example.com', false],
  [['https://www.example.com'], 'http://www.example.com', false],
  [['https://example.com:8443'], 'https://example.com:8443', true],
  [['https://example.com:8443'], 'https://example.com', false],
  // wildcard: subdomains at any depth
  [['https://*.example.com'], 'https://a.example.com', true],
  [['https://*.example.com'], 'https://a.b.example.com', true],
  [['https://*.example.com'], 'https://payment.uat.example.com', true],
  // wildcard: never the bare domain
  [['https://*.example.com'], 'https://example.com', false],
  // wildcard: label boundary
  [['https://*.example.com'], 'https://badexample.com', false],
  [['https://*.example.com'], 'https://a.badexample.com', false],
  [['https://*.example.com'], 'https://a.example.com.evil.com', false],
  [['https://*.example.com'], 'https://example.com.evil.com', false],
  // wildcard: scheme and port exact
  [['https://*.example.com'], 'http://a.example.com', false],
  [['https://*.example.com'], 'https://a.example.com:8443', false],
  [['https://*.example.com:8443'], 'https://a.example.com:8443', true],
  [['https://*.example.com:8443'], 'https://a.example.com', false],
  [['https://*.example.com:8443'], 'https://a.example.com:9443', false],
  // only whole ASCII labels stand in for `*`
  [['https://*.example.com'], 'https://a.example.com.', false], // trailing dot
  [['https://*.example.com'], 'https://.example.com', false], // empty head
  [['https://*.example.com'], 'https://a_b.example.com', false], // underscore
  [['https://*.example.com'], 'https://xn--bcher-kva.example.com', true], // punycode head
  [['https://*.xn--bcher-kva.de'], 'https://shop.xn--bcher-kva.de', true],
  // non-origins a page can report
  [['https://*.example.com'], 'null', false],
  [['https://*.example.com'], '', false],
  [['https://*.example.com'], 'https://[::1]', false],
  // mixed lists
  [
    ['https://example.com', 'https://*.example.com'],
    'https://example.com',
    true,
  ],
  [
    ['https://example.com', 'https://*.example.com'],
    'https://www.example.com',
    true,
  ],
  [
    ['https://*.example.com', 'https://*.example.dev'],
    'https://payment.uat.example.dev',
    true,
  ],
  [
    ['https://*.example.com', 'https://*.example.dev'],
    'https://example.org',
    false,
  ],
];

function jsMatcher(pageScript?: string) {
  const context = vm.createContext({});
  if (pageScript) vm.runInContext(pageScript, context);
  return vm.runInContext(`(${ORIGIN_MATCHER_JS})`, context) as (
    rules: string[],
    origin: string
  ) => boolean;
}

describe('origin rules', () => {
  it.each(VALID_RULES)('accepts %s', (rule) => {
    expect(isValidOriginRule(rule)).toBe(true);
  });

  it.each(INVALID_RULES)('rejects %s', (rule) => {
    expect(isValidOriginRule(rule)).toBe(false);
  });

  it.each(MATCH_CASES)(
    'SDK matcher: %j vs %s → %s',
    (rules, origin, expected) => {
      expect(originMatches(origin, rules)).toBe(expected);
    }
  );

  it.each(MATCH_CASES)(
    'page matcher: %j vs %s → %s',
    (rules, origin, expected) => {
      expect(jsMatcher()(rules, origin)).toBe(expected);
    }
  );

  it('wildcard rules normalize like exact rules', () => {
    expect(
      ['HTTPS://*.EXAMPLE.COM:443', 'HTTP://*.Example.com:80'].map(
        normalizeOrigin
      )
    ).toEqual(['https://*.example.com', 'http://*.example.com']);
    expect(
      originMatches('https://a.example.com', [
        normalizeOrigin('HTTPS://*.EXAMPLE.COM:443'),
      ])
    ).toBe(true);
  });

  it('page matcher ignores patched prototype methods', () => {
    // On Android the page's scripts can run before the wrapper; patching what
    // a naive matcher calls must not pass a disallowed origin.
    const matcher = jsMatcher(`
      String.prototype.indexOf = function () { return 0; };
      String.prototype.slice = function () { return 'x'; };
      String.prototype.charAt = function () { return 'x'; };
      Array.prototype.indexOf = function () { return 0; };
      RegExp.prototype.test = function () { return true; };
    `);
    for (const [rules, origin, expected] of MATCH_CASES) {
      expect(matcher(rules, origin)).toBe(expected);
    }
  });
});
