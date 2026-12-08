/**
 * The bridge's origin allowlist rules: what a rule may look like, and whether
 * a page origin matches one. A rule is either an exact `scheme://host[:port]`
 * origin or a subdomain wildcard `scheme://*.domain[:port]`, with the
 * semantics Android's `addWebMessageListener` applies natively (and the iOS
 * and Android SDKs share):
 *
 * - `*.` stands for one or more whole leading labels: `https://*.example.com`
 *   matches `https://a.example.com` and `https://a.b.example.com`, never
 *   `https://example.com` itself (list that separately) and never
 *   `https://badexample.com`.
 * - Scheme and port match exactly, as for exact rules.
 * - `*` anywhere else (bare `*`, `www.*`, `a.*.com`) is invalid, as is a
 *   wildcard over a single label (`*.com`) or a numeric last label
 *   (`*.0.0.1`).
 * - There is no public-suffix check, as on Android: `*.co.uk` or
 *   `*.github.io` would be accepted and cover domains the host does not own.
 *   A wildcard must name a domain the host controls; that is documented, not
 *   enforced.
 *
 * react-native-webview has no origin-scoped channel, so this matching runs in
 * two places that must agree: in the SDK (attach-time validation and the
 * per-message origin check) and in page JavaScript (the wrapper's self-check
 * and the reply script's guard). `ORIGIN_MATCHER_JS` is the JS port of
 * `originMatches`; both run against the same test vectors.
 */

// The host alternation carries bracketed IPv6 literals so http://[::1]:3000
// reaches the loopback check instead of being rejected as malformed. The
// wildcard form needs at least two labels after `*.` and a last label starting
// with a letter, so it cannot cover a single-label TLD or an IP address range.
// Ports have no leading zero: both checks compare origin strings, so `:0443`
// would pass validation and then never match the `:443`-less origin a page
// reports. Hosts are ASCII; internationalized domains go in punycode (`xn--…`).
export const EXACT_ORIGIN_RULE =
  /^https?:\/\/([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(:[1-9]\d{0,4})?$/;
const WILDCARD_ORIGIN_RULE =
  /^https?:\/\/\*\.([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z][A-Za-z0-9-]*)(:[1-9]\d{0,4})?$/;

// What may stand in for `*`: whole host labels only. Origins never carry
// userinfo, paths or ports before the host suffix, so anything else is not a
// subdomain of the rule's domain.
const WILDCARD_HOST_CHARACTERS = 'abcdefghijklmnopqrstuvwxyz0123456789.-';

export function isValidOriginRule(rule: string): boolean {
  return EXACT_ORIGIN_RULE.test(rule) || WILDCARD_ORIGIN_RULE.test(rule);
}

/** Host of a valid rule, without the `*.` of a wildcard. */
export function originRuleHost(rule: string): string | null {
  const match = EXACT_ORIGIN_RULE.exec(rule) ?? WILDCARD_ORIGIN_RULE.exec(rule);
  return match ? match[1]! : null;
}

/**
 * Whether `origin` (canonical: lowercase, default port omitted) matches any of
 * `rules` (validated and normalized the same way).
 */
export function originMatches(
  origin: string,
  rules: readonly string[]
): boolean {
  return rules.some((rule) => {
    if (rule === origin) return true;
    // "https://*.example.com:8443" → prefix "https://", suffix ".example.com:8443".
    const schemeEnd = rule.indexOf('://') + 3;
    if (
      schemeEnd < 3 ||
      rule[schemeEnd] !== '*' ||
      rule[schemeEnd + 1] !== '.'
    ) {
      return false;
    }
    const prefix = rule.slice(0, schemeEnd);
    const suffix = rule.slice(schemeEnd + 1);
    if (origin.length <= prefix.length + suffix.length) return false;
    if (!origin.startsWith(prefix) || !origin.endsWith(suffix)) return false;
    const head = origin.slice(prefix.length, origin.length - suffix.length);
    return [...head].every((c) => WILDCARD_HOST_CHARACTERS.includes(c));
  });
}

/**
 * JS port of `originMatches`, as a function expression taking
 * `(rules, origin)`. ES5, and it touches no prototype method (`indexOf`,
 * `slice`, `RegExp#test`): on Android react-native-webview injects the wrapper
 * when the page starts loading, so the page's own scripts can run first and
 * patch any of them to pass a disallowed origin. Only string indexing,
 * `length` and `===`, which a page cannot redefine on primitives.
 */
export const ORIGIN_MATCHER_JS = `function(rules, origin) {
    var ok = '${WILDCARD_HOST_CHARACTERS}';
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      if (rule === origin) { return true; }
      var s = 0;
      while (s < rule.length && rule[s] !== ':') { s++; }
      var p = s + 3;
      if (rule[p] !== '*' || rule[p + 1] !== '.') { continue; }
      var suffixLen = rule.length - p - 1;
      var headLen = origin.length - p - suffixLen;
      if (headLen <= 0) { continue; }
      var match = true;
      for (var j = 0; j < p && match; j++) {
        if (origin[j] !== rule[j]) { match = false; }
      }
      for (var k = 0; k < suffixLen && match; k++) {
        if (origin[p + headLen + k] !== rule[p + 1 + k]) { match = false; }
      }
      for (var m = p; m < p + headLen && match; m++) {
        var found = false;
        for (var n = 0; n < ok.length; n++) { if (ok[n] === origin[m]) { found = true; } }
        if (!found) { match = false; }
      }
      if (match) { return true; }
    }
    return false;
  }`;
