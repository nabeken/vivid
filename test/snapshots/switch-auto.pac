// vivid PAC script. Generated; do not edit.

// vivid rule matcher (docs/design.md sections 6 and 7).
//
// This file is embedded verbatim into every generated PAC script, and it is
// also loaded by the extension (as core.gen.mjs) to show which rule matched.
// Both paths run exactly this code. Constraints:
//
//  - No import or export: they are syntax errors in a PAC script. The build
//    appends the export for the extension (scripts/gen-core.mjs).
//  - No references to globals: no browser APIs and no PAC built-ins such as
//    shExpMatch, isInNet or dnsResolve. Only JavaScript built-ins.
//  - No DNS. IP conditions apply only when the host is an IP literal.
//  - Conservative syntax (var and function), so that it runs in any PAC
//    environment and reads plainly.
//  - Plain JavaScript, so that what is reviewed is what runs. Types are in
//    core.gen.d.mts.
//
// Interface:
//   compileRules(conditions) -> compiled     called once when the PAC loads
//   matchRule(compiled, url, host) -> index  called for every request;
//                                            -1 when no rule matches
//
// compileRules throws on anything it does not understand. In a PAC script
// that makes the script fail to load, and with mandatory: true Chrome then
// fails requests instead of falling back to DIRECT.

// Characters allowed in a host pattern. Only "." and "*" are special.
var HOST_PATTERN = /^[a-z0-9._*-]+$/;

// Ranges that the "local" condition treats as local, besides dotless names
// and localhost: loopback, RFC 1918 private, link-local, and IPv6 unique local.
var LOCAL_CIDRS = [
  "127.0.0.0/8",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "::1/128",
  "fc00::/7",
  "fe80::/10"
];

// Lowercases, and removes a trailing dot and IPv6 brackets.
function normalizeHost(host) {
  var h = String(host).toLowerCase();
  if (h.charAt(h.length - 1) === ".") h = h.slice(0, -1);
  if (h.charAt(0) === "[" && h.charAt(h.length - 1) === "]") h = h.slice(1, -1);
  return h;
}

// "a.b.c.d" -> [hi16, lo16], or null.
function parseIPv4(s) {
  var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (m === null) return null;
  var b = [];
  for (var i = 1; i <= 4; i++) {
    var n = parseInt(m[i], 10);
    if (n > 255 || (m[i].length > 1 && m[i].charAt(0) === "0")) return null;
    b.push(n);
  }
  return [b[0] * 256 + b[1], b[2] * 256 + b[3]];
}

// Colon-separated 16-bit groups. A dotted IPv4 tail is allowed only when
// allowV4 is true (the last part of the address).
function parseIPv6Groups(s, allowV4) {
  if (s === "") return [];
  var parts = s.split(":");
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (allowV4 && i === parts.length - 1 && p.indexOf(".") >= 0) {
      var v4 = parseIPv4(p);
      if (v4 === null) return null;
      out.push(v4[0], v4[1]);
    } else if (/^[0-9a-f]{1,4}$/.test(p)) {
      out.push(parseInt(p, 16));
    } else {
      return null;
    }
  }
  return out;
}

// "fd7a::1" (no brackets) -> eight 16-bit groups, or null.
function parseIPv6(s) {
  if (!/^[0-9a-f:.]+$/.test(s)) return null;
  var halves = s.split("::");
  if (halves.length > 2) return null;
  if (halves.length === 1) {
    var all = parseIPv6Groups(s, true);
    return all !== null && all.length === 8 ? all : null;
  }
  var head = parseIPv6Groups(halves[0], false);
  var tail = parseIPv6Groups(halves[1], true);
  if (head === null || tail === null) return null;
  var missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  var groups = head.slice();
  for (var i = 0; i < missing; i++) groups.push(0);
  return groups.concat(tail);
}

// Host (already normalized) -> { v: 4 | 6, w: groups }, or null if it is not an IP literal.
function parseIP(host) {
  var v4 = parseIPv4(host);
  if (v4 !== null) return { v: 4, w: v4 };
  var v6 = host.indexOf(":") >= 0 ? parseIPv6(host) : null;
  if (v6 !== null) return { v: 6, w: v6 };
  return null;
}

// "10.0.0.0/8" or "fd00::/8" -> { v, w, len }. Throws if invalid.
function parseCidr(s) {
  var slash = s.lastIndexOf("/");
  var lenText = slash < 0 ? "" : s.slice(slash + 1);
  if (!/^\d{1,3}$/.test(lenText)) throw new Error("invalid CIDR: " + s);
  var ip = parseIP(String(s.slice(0, slash)).toLowerCase());
  var len = parseInt(lenText, 10);
  if (ip === null || len > (ip.v === 4 ? 32 : 128)) throw new Error("invalid CIDR: " + s);
  return { v: ip.v, w: ip.w, len: len };
}

function inCidr(ip, cidr) {
  if (ip.v !== cidr.v) return false;
  for (var i = 0; i < ip.w.length; i++) {
    var bits = cidr.len - 16 * i;
    if (bits <= 0) return true;
    var mask = bits >= 16 ? 0xffff : (0xffff << (16 - bits)) & 0xffff;
    if ((ip.w[i] & mask) !== (cidr.w[i] & mask)) return false;
  }
  return true;
}

// "*.example.com" matches example.com and every subdomain. Any other "*"
// matches any run of characters, dots included.
//
// A pattern compiles to a list of alternatives, each a list of literal
// segments that sit between the "*"s. Matching is done by globMatch, not by a
// RegExp: a RegExp with several ".*" can backtrack exponentially, and a
// pattern such as "*a*a*a*a*a*a*a*a*b" would then stall every request.
function compileHostPattern(p) {
  if (typeof p !== "string" || !HOST_PATTERN.test(p)) throw new Error("invalid host pattern: " + p);
  if (p.slice(0, 2) === "*.") {
    var body = p.slice(2);
    return [body.split("*"), ("*." + body).split("*")];
  }
  return [p.split("*")];
}

// True if s matches the segments of one alternative. The first segment must
// be a prefix, the last a suffix, and the ones between are found left to
// right. Leftmost matching is enough because the segments are literal, so the
// time is at most proportional to length(s) * length(pattern).
function globMatch(segs, s) {
  var n = segs.length;
  if (n === 1) return s === segs[0];
  var first = segs[0];
  var last = segs[n - 1];
  var end = s.length - last.length;
  if (end < first.length) return false;
  if (s.slice(0, first.length) !== first || s.slice(end) !== last) return false;
  var pos = first.length;
  for (var i = 1; i < n - 1; i++) {
    var at = s.indexOf(segs[i], pos);
    if (at < 0 || at + segs[i].length > end) return false;
    pos = at + segs[i].length;
  }
  return true;
}

function hostMatches(alternatives, h) {
  for (var i = 0; i < alternatives.length; i++) {
    if (globMatch(alternatives[i], h)) return true;
  }
  return false;
}

var LOCAL_COMPILED = null;

function isLocal(host, ip) {
  if (ip === null) {
    if (host.indexOf(".") < 0 && host.indexOf(":") < 0) return true;
    return host === "localhost" || host.slice(-10) === ".localhost";
  }
  if (LOCAL_COMPILED === null) {
    LOCAL_COMPILED = [];
    for (var i = 0; i < LOCAL_CIDRS.length; i++) LOCAL_COMPILED.push(parseCidr(LOCAL_CIDRS[i]));
  }
  for (var j = 0; j < LOCAL_COMPILED.length; j++) {
    if (inCidr(ip, LOCAL_COMPILED[j])) return true;
  }
  return false;
}

function compileRules(conditions) {
  var compiled = [];
  for (var i = 0; i < conditions.length; i++) {
    var c = conditions[i];
    if (c.t === "host") compiled.push({ t: "host", alts: compileHostPattern(c.p) });
    else if (c.t === "cidr") compiled.push({ t: "cidr", cidr: parseCidr(c.p) });
    else if (c.t === "local") compiled.push({ t: "local" });
    else throw new Error("unknown condition type: " + c.t);
  }
  return compiled;
}

// `url` is unused in v1: Chrome strips the path and query of https URLs
// before calling the PAC script, so conditions look at the host only.
function matchRule(compiled, url, host) {
  var h = normalizeHost(host);
  var ip = parseIP(h);
  for (var i = 0; i < compiled.length; i++) {
    var c = compiled[i];
    if (c.t === "host") {
      if (hostMatches(c.alts, h)) return i;
    } else if (c.t === "cidr") {
      if (ip !== null && inCidr(ip, c.cidr)) return i;
    } else if (c.t === "local") {
      if (isLocal(h, ip)) return i;
    }
  }
  return -1;
}

var RULES = [{"t":"local"},{"t":"host","p":"*.corp.example.com"},{"t":"cidr","p":"100.64.0.0/10"},{"t":"cidr","p":"fd7a:115c:a1e0::/48"}];
var RESULTS = ["DIRECT","SOCKS5 100.64.0.10:1080","DIRECT","SOCKS5 100.64.0.10:1080; HTTPS proxy.example.net:443; PROXY [fd7a:115c:a1e0::1]:3128"];
var DEFAULT = "SOCKS5 100.64.0.10:1080; DIRECT";

var COMPILED = compileRules(RULES);
function FindProxyForURL(url, host) {
  var i = matchRule(COMPILED, url, host);
  return i < 0 ? DEFAULT : RESULTS[i];
}
