(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.TransformShared = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const ESCAPE_SENTINEL = "\u0000";

  const unescapeCandidateText = (value) => {
    if (typeof value !== "string") {
      return `${value ?? ""}`;
    }

    return value
      .replaceAll(`${ESCAPE_SENTINEL}[`, "[")
      .replaceAll(`${ESCAPE_SENTINEL}]`, "]")
      .replaceAll(`${ESCAPE_SENTINEL},`, ",")
      .replaceAll(`${ESCAPE_SENTINEL}*`, "\\*")
      .replaceAll(`${ESCAPE_SENTINEL}-`, "\\-")
      .replaceAll(`${ESCAPE_SENTINEL}\\`, "\\");
  };

  const tokenizeEscapes = (value) => {
    if (typeof value !== "string") {
      return `${value ?? ""}`;
    }

    let output = "";
    for (let index = 0; index < value.length; index += 1) {
      const char = value[index];
      if (char === "\\" && index + 1 < value.length) {
        const next = value[index + 1];
        if (next === "[" || next === "]" || next === "," || next === "*" || next === "-" || next === "\\") {
          output += `${ESCAPE_SENTINEL}${next}`;
          index += 1;
          continue;
        }
      }
      output += char;
    }
    return output;
  };

  const splitTopLevelCommaCandidates = (value) => {
    const text = tokenizeEscapes(`${value ?? ""}`);
    const parts = [];
    let current = "";
    let bracketDepth = 0;

    for (const char of text) {
      if (char === "[" && !current.endsWith(ESCAPE_SENTINEL)) {
        bracketDepth += 1;
        current += char;
        continue;
      }
      if (char === "]" && !current.endsWith(ESCAPE_SENTINEL)) {
        bracketDepth = Math.max(0, bracketDepth - 1);
        current += char;
        continue;
      }
      if (char === "," && bracketDepth === 0 && current[current.length - 1] !== ESCAPE_SENTINEL) {
        parts.push(current.trim());
        current = "";
        continue;
      }
      current += char;
    }

    if (current || text.endsWith(",")) {
      parts.push(current.trim());
    }

    return parts
      .map((entry) => entry.trim())
      .filter(Boolean);
  };

  const expandBracketAlternatives = (value) => {
    const text = tokenizeEscapes(`${value ?? ""}`.trim());
    if (!text) {
      return [""];
    }

    let openIndex = -1;
    for (let index = 0; index < text.length; index += 1) {
      if (text[index] === "[" && text[index - 1] !== ESCAPE_SENTINEL) {
        openIndex = index;
        break;
      }
    }
    if (openIndex < 0) {
      return [text];
    }

    let depth = 0;
    let closeIndex = -1;
    for (let index = openIndex; index < text.length; index += 1) {
      const char = text[index];
      if (char === "[" && text[index - 1] !== ESCAPE_SENTINEL) {
        depth += 1;
      } else if (char === "]" && text[index - 1] !== ESCAPE_SENTINEL) {
        depth -= 1;
        if (depth === 0) {
          closeIndex = index;
          break;
        }
      }
    }

    if (closeIndex < 0) {
      return [text];
    }

    const prefix = text.slice(0, openIndex);
    const inner = text.slice(openIndex + 1, closeIndex);
    const suffix = text.slice(closeIndex + 1);
    const branches = splitTopLevelCommaCandidates(inner);
    if (branches.length === 0) {
      return [text];
    }

    const variants = [];
    for (const branch of branches) {
      const nested = expandBracketAlternatives(`${prefix}${branch}${suffix}`);
      for (const candidate of nested) {
        variants.push(candidate);
      }
    }

    return variants;
  };

  const splitCommaSeparatedValues = (value) => {
    if (Array.isArray(value)) {
      return value
        .flatMap((entry) => splitCommaSeparatedValues(entry))
        .filter(Boolean);
    }

    if (typeof value !== "string") {
      return [];
    }

    return splitTopLevelCommaCandidates(value)
      .flatMap((entry) => expandBracketAlternatives(entry))
      .map((entry) => unescapeCandidateText(`${entry ?? ""}`.trim()))
      .filter(Boolean);
  };

  const splitDelimitedRow = (line, delimiter = ",") => {
    const source = tokenizeEscapes(`${line ?? ""}`);
    const separator = typeof delimiter === "string" && delimiter.length > 0
      ? delimiter
      : ",";
    const cells = [];
    let current = "";
    let quoted = false;
    let bracketDepth = 0;

    for (let index = 0; index < source.length; index += 1) {
      const char = source[index];
      if (char === "\"") {
        if (quoted && source[index + 1] === "\"") {
          current += "\"";
          index += 1;
          continue;
        }
        quoted = !quoted;
        continue;
      }
      if (!quoted) {
        if (char === "[" && source[index - 1] !== ESCAPE_SENTINEL) {
          bracketDepth += 1;
        } else if (char === "]" && source[index - 1] !== ESCAPE_SENTINEL) {
          bracketDepth = Math.max(0, bracketDepth - 1);
        }
      }
      if (
        !quoted &&
        bracketDepth === 0 &&
        source.slice(index, index + separator.length) === separator
      ) {
        cells.push(unescapeCandidateText(current.trim()));
        current = "";
        index += separator.length - 1;
        continue;
      }
      current += char;
    }

    cells.push(unescapeCandidateText(current.trim()));
    return cells;
  };

  const splitReplacementCandidates = (value) => splitCommaSeparatedValues(value);
  const splitMatchCandidates = (value) => splitCommaSeparatedValues(value);

  const normalizeReplacementCandidates = (value, isRegex = false, fallbackValue = "") => {
    const fallback = `${fallbackValue ?? value ?? ""}`.trim();
    if (isRegex) {
      return fallback ? [fallback] : [];
    }
    const candidates = splitReplacementCandidates(value);
    if (candidates.length > 0) {
      return candidates;
    }
    return fallback ? [fallback] : [];
  };

  const expandRegexReplacementTemplate = (
    template,
    matchedText,
    captures = [],
    groups = null,
    sourceText = "",
    offset = 0
  ) => {
    return `${template ?? ""}`.replace(/\$(\$|&|`|'|<([A-Za-z][A-Za-z0-9_]*)>|[0-9]{1,2})/g, (...args) => {
      const token = args[0];
      const marker = args[1];
      const groupName = args[2];
      if (marker === "$") {
        return "$";
      }
      if (marker === "&") {
        return matchedText;
      }
      if (marker === "`") {
        return `${sourceText ?? ""}`.slice(0, offset);
      }
      if (marker === "'") {
        return `${sourceText ?? ""}`.slice(offset + matchedText.length);
      }
      if (groupName) {
        return groups && Object.prototype.hasOwnProperty.call(groups, groupName)
          ? `${groups[groupName] ?? ""}`
          : "";
      }
      const groupIndex = Number(marker);
      if (Number.isFinite(groupIndex) && groupIndex > 0 && groupIndex <= captures.length) {
        return `${captures[groupIndex - 1] ?? ""}`;
      }
      if (marker.length === 2) {
        const firstDigitIndex = Number(marker[0]);
        if (firstDigitIndex > 0 && firstDigitIndex <= captures.length) {
          return `${captures[firstDigitIndex - 1] ?? ""}${marker[1]}`;
        }
    }
    return token;
  });
  };

  const DEFAULT_RUBY_MARKERS = Object.freeze({
    open: "《",
    close: "》"
  });

  const normalizeRubyMarkers = (value, fallback = DEFAULT_RUBY_MARKERS) => {
    const fallbackOpen = `${fallback?.open ?? DEFAULT_RUBY_MARKERS.open}`.trim() || DEFAULT_RUBY_MARKERS.open;
    const fallbackClose = `${fallback?.close ?? DEFAULT_RUBY_MARKERS.close}`.trim() || DEFAULT_RUBY_MARKERS.close;
    const open = `${value?.open ?? fallbackOpen}`.trim() || fallbackOpen;
    const close = `${value?.close ?? fallbackClose}`.trim() || fallbackClose;
    return { open, close };
  };

  const normalizeRubyRuntimeSettings = (value) => {
    return {
      enabled: value?.enabled !== false,
      hidden: value?.hidden === true,
      default_markers: normalizeRubyMarkers(value?.default_markers),
      max_base_length: Number.isFinite(Number(value?.max_base_length))
        ? Math.max(1, Math.floor(Number(value.max_base_length)))
        : 24,
      max_ruby_length: Number.isFinite(Number(value?.max_ruby_length))
        ? Math.max(1, Math.floor(Number(value.max_ruby_length)))
        : 24
    };
  };

  const normalizeRubyMarkerMap = (value, options = {}) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return {};
    }

    const { lowerCaseKeys = false } = options;
    const entries = [];
    for (const [rawKey, rawMarkers] of Object.entries(value)) {
      const key = lowerCaseKeys
        ? `${rawKey ?? ""}`.trim().toLowerCase()
        : `${rawKey ?? ""}`.trim();
      if (!key) {
        continue;
      }
      entries.push([key, normalizeRubyMarkers(rawMarkers)]);
    }

    return Object.fromEntries(entries);
  };

  const normalizePageRubySettings = (value) => {
    return {
      url_overrides: normalizeRubyMarkerMap(value?.url_overrides),
      domain_defaults: normalizeRubyMarkerMap(value?.domain_defaults, { lowerCaseKeys: true })
    };
  };

  const areRubyMarkersEqual = (left, right) => {
    const normalizedLeft = normalizeRubyMarkers(left);
    const normalizedRight = normalizeRubyMarkers(right);
    return normalizedLeft.open === normalizedRight.open && normalizedLeft.close === normalizedRight.close;
  };

  const resolveEffectiveRubySettings = (pageRubySettings, runtimeRubySettings, url = "", hostname = "") => {
    const normalizedRuntimeSettings = normalizeRubyRuntimeSettings(runtimeRubySettings);
    const normalizedPageRubySettings = normalizePageRubySettings(pageRubySettings);
    const normalizedUrl = `${url ?? ""}`.trim();
    const normalizedHostname = `${hostname ?? ""}`.trim().toLowerCase();

    if (normalizedUrl && normalizedPageRubySettings.url_overrides[normalizedUrl]) {
      return {
        markers: normalizeRubyMarkers(
          normalizedPageRubySettings.url_overrides[normalizedUrl],
          normalizedRuntimeSettings.default_markers
        ),
        source: "url"
      };
    }

    if (normalizedHostname && normalizedPageRubySettings.domain_defaults[normalizedHostname]) {
      return {
        markers: normalizeRubyMarkers(
          normalizedPageRubySettings.domain_defaults[normalizedHostname],
          normalizedRuntimeSettings.default_markers
        ),
        source: "domain"
      };
    }

    return {
      markers: normalizeRubyMarkers(normalizedRuntimeSettings.default_markers),
      source: "default"
    };
  };

  // Rubyflamの固定生成物。更新はtools/sync-rubyflam.mjsを使う。
  const rubyflam = (() => {
    const module = { exports: {} };
    // BEGIN RUBYFLAM GENERATED CLASSIC
/*!
MIT License

Copyright (c) 2026 KiNoTch.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// Generated by tools/build-classic.mjs; do not edit.
(function(root,factory){
const api=factory();
if(typeof module==='object' && module.exports) module.exports=api;
else root.Rubyflam=api;
})(globalThis,function(){
'use strict';
// Output consumes the shared parser result. No second syntax recognizer.
function restoreOriginal(result) {
  return result.segments.map(segment => segment.raw).join("");
}

const spanEqual = (a,b) => a.start === b.start && a.end === b.end;
// A complete inner bracket pair is sufficient for the conservative
// unresolved-markup diagnostic; do not rescan an unmatched prefix.
const aozoraMarkup = value => /※［＃|［＃|〔[^〔〕]*〕/u.test(value);
const diagnostic = (code,span) => ({code,span:{...span}});

// Meaning comparison deliberately ignores explicit-vs-implicit notation
// and source offsets that move when canonical delimiters are inserted.
function signature(result) {
  const parts = [];
  for (const s of result.segments) {
    if (s.type === "text") {
      const previous=parts.at(-1);
      if (previous?.[0] === "text") previous[1] += s.raw;
      else parts.push(["text",s.raw]);
    } else {
      parts.push([s.type,s.side,s.base,s.reading,
        s.notation === "annotation-reference" ? "reference" : "inline"]);
    }
  }
  return JSON.stringify(parts);
}

// Canonical ordinary ruby output is explicit full-width bar syntax.
// Conversion is transactional: no partial or lossy output on failure.
function convertParsedNotation(result,target,parseTarget) {
  const diagnostics = [...result.diagnostics];
  const chunks = [];
  let failed = false;
  for (const s of result.segments) {
    if (s.type === "text") {
      chunks.push(s.raw);
      if (result.format === "aozora" && target === "narou" && aozoraMarkup(s.raw)) {
        diagnostics.push(diagnostic("non-ruby-markup-preserved",s.span));
      }
      continue;
    }
    const ordinary = s.type === "ruby" && s.side === "default" &&
      s.notation !== "annotation-reference" && s.notation !== "annotation-range";
    if (!ordinary) {
      if (target === result.format && target === "aozora") {
        chunks.push(s.raw);
      } else {
        failed=true;
        diagnostics.push(diagnostic("target-annotation-unrepresentable",s.span));
      }
      continue;
    }
    if (target === "narou" && result.format === "aozora" &&
        (aozoraMarkup(s.base) || aozoraMarkup(s.reading))) {
      failed=true;
      diagnostics.push(diagnostic("target-gaiji-or-accent-unrepresentable",s.span));
      continue;
    }
    if (target === "narou" && (Array.from(s.base).length > 10 ||
        Array.from(s.reading).length > 10)) {
      failed=true;
      diagnostics.push(diagnostic("target-length-limit",s.span));
      continue;
    }
    chunks.push("｜"+s.base+"《"+s.reading+"》");
  }
  if (!failed) {
    const text=chunks.join("");
    if (signature(parseTarget(text)) === signature(result)) {
      return {ok:true,format:target,text,diagnostics};
    }
    failed=true;
    diagnostics.push(diagnostic("target-reparse-mismatch",{start:0,end:result.source.length}));
  }
  return {ok:false,format:result.format,text:restoreOriginal(result),diagnostics};
}

const escapeHtml = value => value.replace(/[&<>"']/g,c=>({
  "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
})[c]);

// Partition the displayed text, attaching backward-reference annotations to
// the parent they reference, not repeating that parent a second time.
function displayUnits(result,diagnostics) {
  const units=[];
  for(const s of result.segments) {
    if(s.type==="text") {
      units.push({kind:"text",raw:s.raw,span:s.span});
      continue;
    }
    if(s.notation!=="annotation-reference") {
      units.push({kind:"marked",base:s.base,baseSpan:s.baseSpan,marks:[s],span:s.span});
      continue;
    }
    const previous=units.at(-1);
    if(previous?.kind==="marked" && spanEqual(previous.baseSpan,s.baseSpan)) {
      previous.marks.push(s);
      previous.span={start:previous.span.start,end:s.span.end};
    } else if(previous?.kind==="text" && previous.span.end===s.span.start &&
      s.baseSpan.end===previous.span.end && s.baseSpan.start>=previous.span.start &&
      previous.raw.slice(s.baseSpan.start-previous.span.start)===s.base) {
      units.pop();
      const n=s.baseSpan.start-previous.span.start;
      if(n>0) units.push({kind:"text",raw:previous.raw.slice(0,n),
        span:{start:previous.span.start,end:s.baseSpan.start}});
      units.push({kind:"marked",base:s.base,baseSpan:s.baseSpan,marks:[s],
        span:{start:s.baseSpan.start,end:s.span.end}});
    } else {
      units.push({kind:"text",raw:s.raw,span:s.span});
      diagnostics.push(diagnostic("render-unmatched-reference",s.span));
    }
  }
  return units;
}

// Return a safe HTML fragment and explicit unresolved-feature diagnostics.
// User-controlled source can only appear as escaped text, never as markup.
// The left reading is nested on the opposite CSS ruby side; no full Aozora
// layout or gaiji glyph lookup is implied.
function renderHtml(result) {
  const diagnostics=[...result.diagnostics];
  const chunks=[];
  for(const unit of displayUnits(result,diagnostics)) {
    if(unit.kind==="text") {
      chunks.push(escapeHtml(unit.raw));
      continue;
    }
    let html=escapeHtml(unit.base);
    const hasLeft=unit.marks.some(mark=>mark.side==="left");
    for(const s of unit.marks) {
      if(result.format==="aozora" && (aozoraMarkup(s.base)||aozoraMarkup(s.reading))) {
        diagnostics.push(diagnostic("render-unresolved-aozora-markup",s.span));
      }
      const note=s.type==="note"?' data-rubyflam-kind="note"':"";
      // ruby-position inherits. When an opposite-side outer ruby encloses
      // a normal reading, pin that inner reading to the normal side.
      const side=s.side==="left"?' style="ruby-position:under"':
        hasLeft?' style="ruby-position:over"':"";
      html="<ruby"+note+side+">"+html+"<rp>（</rp><rt>"+
        escapeHtml(s.reading)+"</rt><rp>）</rp></ruby>";
    }
    chunks.push(html);
  }
  return {html:chunks.join(""),diagnostics};
}



// Rubyflam — shared source-position scanner.
// Ruby character/range/length rules adapted from JO runtime/transform-shared.js
// blob 24518621cb7816f8daee6bc67911a14bed74cac6. See docs/COMPATIBILITY.md.
const HAN = /\p{Script=Han}/u;
const HIRA = /\p{Script=Hiragana}/u;
const KATA = /\p{Script=Katakana}/u;
const LATIN = /\p{Script=Latin}/u;
// Aozora input manual §§4-1, 5, 6: three alphabets and embedded punctuation.
const AOZORA_ALPHABET = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;
const AOZORA_WORD_PUNCTUATION = /[.,·・:;?!&'’．，：；？！＆-]/u;
// A bounded raw accent range, not a glyph decoder. The official accent
// table includes macron (_) and the range may cover a whole sentence.
const ACCENT_BODY = /^[\p{Script=Latin}\p{Mark}\d '’\x60^~:,\/&._;?!-]+$/u;
const ACCENT_MARK = /[a-z]['\x60^~:,&\/_]/i;
const SPECIAL_HAN = new Set(["仝", "々", "〆", "〇", "ヶ"]);
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
// Exact legacy JO block ranges, including combining dakuten. Keep these
// separate from the official Narou profile's provisional character rules.
const LEGACY_KANA = /^[\u3040-\u309f\u30a0-\u30ff\u31f0-\u31ff\uff66-\uff9d]+$/u;
const NAROU_KANA = /^(?:\p{Script=Hiragana}|\p{Script=Katakana}|[\u30FC\u30FB])+$/u;
const span = (start, end) => ({ start, end });
// Legacy JO's explicitly requested loose parent boundary. Official modes
// never consult this rule.
const LOOSE_BOUNDARY = /[\s\u3000。、，．,.!！?？:：;；\/／\\|｜「」『』（）()［］\[\]【】〈〉《》<>]/u;
const DEFAULT_RUBY_MARKERS = Object.freeze({open:"《",close:"》"});

function charAt(source, at) {
  return String.fromCodePoint(source.codePointAt(at));
}

function baseKind(c, previous) {
  if (SPECIAL_HAN.has(c) || HAN.test(c)) return "han";
  if (HIRA.test(c)) return "hiragana";
  if (KATA.test(c)) return "katakana";
  if (c === "ー" || c === "\u3099" || c === "\u309a") {
    return previous === "hiragana" || previous === "katakana" ? previous : null;
  }
  if (LATIN.test(c)) return "latin";
  return null;
}

// Gaiji syntax describes both ideographs and non-ideographic symbols.
// Classify only documented labels and explicit valid Unicode scalars;
// never derive a glyph from a descriptive name or a JIS number alone.
function gaijiKind(raw, previous) {
  const body=raw.slice(3,-1);
  const unicode=/(?:^|、)\s*U\+([0-9A-Fa-f]{4,6})(?=\s*(?:、|$))/u.exec(body);
  if(unicode){
    const cp=Number.parseInt(unicode[1],16);
    if(cp<=0x10ffff && !(cp>=0xd800 && cp<=0xdfff)){
      const c=String.fromCodePoint(cp);
      return {kind:AOZORA_ALPHABET.test(c)?"alphabet":baseKind(c,previous),known:true};
    }
    return {kind:null,known:false};
  }
  if(/(?:^|、)\s*第[34３４]水準/u.test(body) || /^「[^」]*(?:へん|つくり|＋)[^」]*」/u.test(body)) return {kind:"han",known:true};
  if(/^二の字点(?:、|$)/u.test(body)) return {kind:"han",known:true};
  if(/^ギリシア小文字ファイナルSIGMA(?:、|$)/u.test(body)) return {kind:"alphabet",known:true};
  if(/^コト(?:、|$)/u.test(body)) return {kind:"katakana",known:true};
  if(/^(?:感嘆符|疑問符|ローマ数字)/u.test(body)) return {kind:null,known:true};
  return {kind:null,known:false};
}

// Aozora annotations can contain further gaiji annotations. Treat their
// balanced source ranges as indivisible without resolving glyph images.
function readAnnotation(source, at) {
  let depth = 1;
  let i = at + 2;
  while (i < source.length) {
    if (LINE_BREAK.test(source[i])) break;
    if (source.startsWith("［＃", i)) {
      depth++;
      i += 2;
      continue;
    }
    if (source[i] === "］") {
      i++;
      if (--depth === 0) return {end: i, closed: true};
      continue;
    }
    i += charAt(source, i).length;
  }
  return {end: i, closed: false};
}

function readDelimited(source, at, open, close, aozora = false, legacy = false) {
  let nested = false;
  let i = at + open.length;
  while (i < source.length) {
    const c = charAt(source, i);
    if (!legacy && LINE_BREAK.test(c)) break;
    if (aozora && source.startsWith("［＃", i)) {
      const a = readAnnotation(source, i);
      i = a.end;
      if (!a.closed) break;
      continue;
    }
    if (source.startsWith(close, i)) return { end: i + close.length, readingEnd: i, nested };
    if (!legacy && source.startsWith(open, i)) {
      nested = true;
      if (open === "(" || open === "（" || open === "〔") break;
    }
    i += c.length;
  }
  return { end: i, readingEnd: null, nested };
}

function withinRubyLengthLimit(value, maxLength) {
  if (!value.length) return false;
  if (maxLength === null) return true;
  let count = 0;
  for (const c of value) if (++count > maxLength) return false;
  return true;
}

function finiteLimit(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

function inspectRubyPairLimits(base, ruby, options = {}) {
  const baseLength = Array.from(String(base ?? "")).length;
  const rubyLength = Array.from(String(ruby ?? "")).length;
  const maxBaseLength = finiteLimit(options.maxBaseLength);
  const maxRubyLength = finiteLimit(options.maxRubyLength);
  const baseWithinLimit = maxBaseLength === null || baseLength <= maxBaseLength;
  const rubyWithinLimit = maxRubyLength === null || rubyLength <= maxRubyLength;
  return {baseLength, rubyLength, maxBaseLength, maxRubyLength,
    baseWithinLimit, rubyWithinLimit, accepted:baseWithinLimit && rubyWithinLimit};
}

function parse(source, format, legacy = null) {
  if (typeof source !== "string") throw new TypeError("source must be a string");
  const narou = format === "narou";
  const aozora = format === "aozora";
  const maxBase = narou ? 10 : finiteLimit(legacy?.maxBaseLength);
  const maxReading = narou ? 10 : finiteLimit(legacy?.maxRubyLength);
  const pairFits = (base, reading) => withinRubyLengthLimit(base,maxBase) &&
    withinRubyLengthLimit(reading,maxReading);
  const segments = [];
  const diagnostics = [];
  let cursor = 0;
  let i = 0;
  let runStart = 0;
  let runKind = null;
  let looseStart = 0;
  let explicit = null;
  let opening = null;
  let referenceFloor = 0;
  const emitText = end => {
    if (cursor < end) segments.push({type: "text", span: span(cursor, end), raw: source.slice(cursor, end)});
  };
  const reset = end => {
    runStart = end;
    looseStart = end;
    runKind = null;
    explicit = null;
  };
  const note = (code, start, end) => diagnostics.push({code, span: span(start, end)});
  const emitMarked = (type, rawStart, end, baseStart, baseEnd, readingStart, readingEnd, side, notation) => {
    emitText(rawStart);
    segments.push({
      type, span: span(rawStart, end), raw: source.slice(rawStart, end),
      baseSpan: span(baseStart, baseEnd), readingSpan: span(readingStart, readingEnd),
      base: source.slice(baseStart, baseEnd), reading: source.slice(readingStart, readingEnd),
      side, notation
    });
    cursor = end;
  };
  const extendRun = (kind, start) => {
    if (!kind || kind !== runKind) runStart = start;
    runKind = kind;
  };
  while (i < source.length) {
    const c = charAt(source, i);
    const next = i + c.length;
    if (LINE_BREAK.test(c)) {
      referenceFloor=next;
      if(legacy){
        // Legacy explicit scopes can cross a newline; implicit ones cannot.
        runStart=next;
        runKind=null;
        looseStart=next;
      }else reset(next);
      i = next;
      continue;
    }
    if (aozora && source.startsWith("※［＃", i)) {
      const a = readAnnotation(source, i + 1);
      if (a.closed) {
        const g=gaijiKind(source.slice(i,a.end),runKind);
        extendRun(g.kind,i);
        if(!g.known) note("unclassified-gaiji",i,a.end);
      } else {
        note("unclosed-gaiji", i, a.end);
        reset(a.end);
      }
      i = a.end;
      continue;
    }
    if (aozora && c === "〔") {
      const a = readDelimited(source, i, "〔", "〕", true);
      const body = a.readingEnd === null ? "" : source.slice(next, a.readingEnd);
      // Preserve the complete accent range; never split its delimiters.
      // A multiword range requires explicit ruby scope rather than guessing
      // which enclosed word should be the parent.
      if (!a.nested && ACCENT_BODY.test(body) && ACCENT_MARK.test(body)) {
        extendRun(body.includes(" ") ? null : "alphabet", i);
        i = a.end;
        continue;
      }
    }
    // Preserve all non-ruby directives verbatim. Recognize only the ruby
    // and ruby-like annotations explicitly covered by the official forms.
    if (aozora && source.startsWith("［＃", i)) {
      const a = readAnnotation(source, i);
      if (!a.closed) {
        note("unclosed-annotation", i, a.end);
        if(opening) opening.invalid=true;
      } else {
        const raw = source.slice(i, a.end);
        const start = /^［＃(左に)?(ルビ|注記)付き］$/u.exec(raw);
        const end = /^［＃(左に)?「(.+?)」の(ルビ|注記)付き終わり］$/du.exec(raw);
        const backward = /^［＃「(.+?)」(の左に|に)「(.+?)」の(ルビ|注記)］$/du.exec(raw);
        if (start && (start[1] || start[2] === "注記")) {
          if (opening) {
            note("nested-annotation-range", opening.start, a.end);
            opening.depth++;
            opening.invalid=true;
          } else {
            opening = {start: i, end: a.end, kind: start[2], side: start[1] ? "left" : "default",depth:1,invalid:false};
          }
        } else if (end && (end[1] || end[3] === "注記")) {
          const side = end[1] ? "left" : "default";
          const nestedClose=opening && opening.depth>1;
          if(nestedClose){
            opening.depth--;
          } else if (opening && !opening.invalid && opening.kind === end[3] && opening.side === side &&
              cursor <= opening.start && opening.end < i) {
            const [r0, r1] = end.indices[2];
            emitMarked(end[3] === "ルビ" ? "ruby" : "note",
              opening.start, a.end, opening.end, i, i + r0, i + r1, side, "annotation-range");
          } else {
            const code=opening && (opening.invalid || cursor>opening.start) ?
              "overlapping-annotation-range" : "unmatched-annotation-range";
            note(code, opening?.start ?? i, a.end);
          }
          if(!nestedClose) opening=null;
        } else if (backward && (backward[2] === "の左に" || backward[4] === "注記")) {
          const target = backward[1];
          const side = backward[2] === "の左に" ? "left" : "default";
          const previous = segments.at(-1);
          // For right+left ruby the quoted target refers to the parent,
          // NOT to the parent plus its preceding right-reading notation.
          let base = null;
          if (previous?.type !== "text" && previous?.span.end === i && previous.base === target) {
            base = previous.baseSpan;
          } else if (i - target.length >= Math.max(cursor,referenceFloor) && source.slice(i - target.length, i) === target) {
            base = span(i - target.length, i);
          }
          if (base) {
            const [r0, r1] = backward.indices[3];
            emitMarked(backward[4] === "ルビ" ? "ruby" : "note",
              i, a.end, base.start, base.end, i + r0, i + r1, side, "annotation-reference");
          } else {
            note("unmatched-annotation-base", i, a.end);
          }
        } else if(opening) {
          // Unknown layout directives inside a range are not literal parent
          // characters. Keep their raw source instead of inventing layout.
          opening.invalid=true;
          note("unsupported-annotation-in-range",i,a.end);
        }
      }
      referenceFloor=a.end;
      i = a.end;
      reset(i);
      continue;
    }
    const customOpen = legacy && source.startsWith(legacy.markers.open, i);
    if (!customOpen && (c === "｜" || (!aozora && c === "|"))) {
      explicit = i;
      runKind = null;
      runStart = next;
      looseStart = next;
      i = next;
      continue;
    }
    const paren = narou && (c === "(" || c === "（");
    if (legacy ? customOpen : c === "《" || paren) {
      const open = legacy ? legacy.markers.open : c;
      const close = legacy ? legacy.markers.close : c === "《" ? "》" : c === "(" ? ")" : "）";
      const readingStart = i + open.length;
      // Parentheses outside a possible ruby are ordinary text. Do not eat a
      // separate ruby inside an unrelated parenthetical expression.
      const suppressed = paren && explicit === i - 1;
      const potential = !paren || suppressed || (runKind === "han" && runStart < i);
      if (!potential) {
        runKind = null;
        runStart = next;
        i = next;
        continue;
      }
      const part = readDelimited(source, i, open, close, aozora, !!legacy);
      const start = i;
      if (paren && !suppressed && (part.readingEnd === null || part.nested ||
          !NAROU_KANA.test(source.slice(next, part.readingEnd)))) {
        // This is ordinary parenthetical prose, not a ruby candidate.
        // Resume inside it so an independently valid ruby is not swallowed.
        extendRun(null, i);
        i = next;
        continue;
      }
      if (part.readingEnd === null || part.nested) {
        if (!paren) note(part.nested ? "nested-ruby" : "unclosed-ruby", start, part.end);
        i = part.end;
        reset(i);
        continue;
      }
      // Suppression consumes its syntactic scope, but keeps literal raw text.
      // Whether Narou's display hides the bar is still an observation case.
      if (suppressed) {
        i = part.end;
        reset(i);
        continue;
      }
      let hasBar = !paren && explicit !== null;
      const reading = source.slice(readingStart, part.readingEnd);
      // JO accepts a strict implicit range first, then its optional loose
      // range. An unusable explicit range can fall back to an implicit one.
      if (legacy && hasBar && !pairFits(source.slice(explicit+1,start),reading)) {
        // The old normalizer never inserts a second bar in an already
        // explicit candidate, even when the pair is too long.
        if(legacy.normalizeOnly){
          i=part.end;
          reset(i);
          continue;
        }
        hasBar=false;
      }
      let baseStart = hasBar ? explicit + 1 : runStart;
      let implicitKindOK = aozora ? runKind !== null : runKind === "han";
      if (legacy && !hasBar && legacy.allowLooseImplicitBase === true &&
          (!implicitKindOK || !pairFits(source.slice(baseStart,start),reading))) {
        baseStart=looseStart;
        implicitKindOK=baseStart<start;
      }
      const rawStart = hasBar ? explicit : baseStart;
      const base = source.slice(baseStart, start);
      const validBase = hasBar || implicitKindOK;
      const validReading = aozora || hasBar || (legacy ? LEGACY_KANA.test(reading.trim()) : NAROU_KANA.test(reading));
      const withinLimit = pairFits(base, reading);
      // Narou's help warns about these characters but does not specify all
      // acceptance cases. Do not silently truncate or claim exact parity.
      const ambiguousSymbols = narou && /[&"<>]/u.test(base + reading);
      if (validBase && base.length && reading.length && validReading && withinLimit && !ambiguousSymbols) {
        emitMarked("ruby", rawStart, part.end, baseStart, start, readingStart, part.readingEnd,
          "default", paren ? "parentheses" : hasBar ? "explicit" : "implicit");
      } else if (!paren) {
        const code = ambiguousSymbols ? "unverified-symbol" :
          !withinLimit ? "length-limit" : "unrecognized-ruby";
        note(code, hasBar ? explicit : start, part.end);
      }
      i = part.end;
      reset(i);
      continue;
    }
    // Iterate by code point, but retain source indices in UTF-16 units.
    const alphabet = aozora && (
      AOZORA_ALPHABET.test(c) ||
      (runKind === "alphabet" && AOZORA_WORD_PUNCTUATION.test(c) &&
        next < source.length && AOZORA_ALPHABET.test(charAt(source, next)))
    );
    extendRun(alphabet ? "alphabet" : baseKind(c, runKind), i);
    if (legacy && LOOSE_BOUNDARY.test(c)) looseStart=next;
    i = next;
  }
  if (opening) note("unclosed-annotation-range", opening.start, source.length);
  emitText(source.length);
  return { source, format, segments, diagnostics };
}

function parseNarou(source) {
  return parse(source, "narou");
}

function parseAozora(source) {
  return parse(source, "aozora");
}

// Explicit compatibility profile for the real JO/TAR caller contracts.
// No URL settings, hidden/enabled UI state or orthography logic belong here.
function normalizeLegacyMarkers(markers) {
  return {
    open:String(markers?.open ?? DEFAULT_RUBY_MARKERS.open).trim() || DEFAULT_RUBY_MARKERS.open,
    close:String(markers?.close ?? DEFAULT_RUBY_MARKERS.close).trim() || DEFAULT_RUBY_MARKERS.close
  };
}

function parseLegacyRuby(source, markers=DEFAULT_RUBY_MARKERS, options={}) {
  return parse(String(source ?? ""), "legacy", {...options,markers:normalizeLegacyMarkers(markers)});
}

function legacySegments(result) {
  return result.segments.map(s => s.type==="text" ? {type:"text",text:s.raw} :
    {type:"ruby",text:result.source.slice(s.baseSpan.start,s.span.end),base:s.base,ruby:s.reading});
}

function parseRubySegments(value, markers=DEFAULT_RUBY_MARKERS, options={}) {
  return legacySegments(parseLegacyRuby(value,markers,options));
}

function normalizeNarouRubyText(value,options={}) {
  const result=parse(String(value ?? ""), "legacy", {...options,markers:DEFAULT_RUBY_MARKERS,normalizeOnly:true});
  return result.segments.map(s => s.type==="ruby" && s.notation==="implicit" ? "｜"+s.raw : s.raw).join("");
}

function parseRenderableRubySegments(value,pageMarkers=DEFAULT_RUBY_MARKERS,options={}) {
  const primary=parseLegacyRuby(value,DEFAULT_RUBY_MARKERS,{
    ...options,allowLooseImplicitBase:options.allowLooseNarouImplicitBase===true
  });
  const markers=normalizeLegacyMarkers(pageMarkers);
  if(markers.open===DEFAULT_RUBY_MARKERS.open && markers.close===DEFAULT_RUBY_MARKERS.close) {
    return legacySegments(primary);
  }
  const segments=[];
  const push=s=>{
    const last=segments.at(-1);
    if(s.type==="text" && last?.type==="text") last.text+=s.text;
    else segments.push(s);
  };
  for(const s of primary.segments){
    if(s.type!=="text") {
      push({type:"ruby",text:primary.source.slice(s.baseSpan.start,s.span.end),base:s.base,ruby:s.reading});
      continue;
    }
    for(const page of parseRubySegments(s.raw,markers,{
      ...options,allowLooseImplicitBase:options.allowLoosePageImplicitBase===true
    })) push(page);
  }
  return segments;
}

function hasRubySegments(segments) {
  return Array.isArray(segments) && segments.some(s=>s?.type==="ruby");
}



function convertNotation(result, target) {
  if (target !== "narou" && target !== "aozora") {
    throw new TypeError("target must be narou or aozora");
  }
  return convertParsedNotation(result, target, target === "narou" ? parseNarou : parseAozora);
}

return Object.freeze({DEFAULT_RUBY_MARKERS,convertNotation,hasRubySegments,inspectRubyPairLimits,normalizeNarouRubyText,parseAozora,parseLegacyRuby,parseNarou,parseRenderableRubySegments,parseRubySegments,renderHtml,restoreOriginal});
});
    // END RUBYFLAM GENERATED CLASSIC
    return module.exports;
  })();
  const inspectRubyPairLimits = rubyflam.inspectRubyPairLimits;
  const normalizeNarouRubyText = rubyflam.normalizeNarouRubyText;
  const parseRubySegments = rubyflam.parseRubySegments;
  const parseRenderableRubySegments = rubyflam.parseRenderableRubySegments;
  const hasRubySegments = rubyflam.hasRubySegments;

  const isNegativeMatchCandidate = (value) => {
    const text = `${value ?? ""}`;
    return text.startsWith("-") && !text.startsWith("\\-");
  };

  const normalizeMatcherCandidateLiteral = (value) => {
    const text = `${value ?? ""}`;
    return text.startsWith("\\-") ? text.slice(1) : text;
  };

  const splitPositiveNegativeCandidates = (value) => {
    const positive = [];
    const negative = [];
    for (const candidate of splitMatchCandidates(value)) {
      if (isNegativeMatchCandidate(candidate)) {
        const normalized = normalizeMatcherCandidateLiteral(candidate.slice(1).trim());
        if (normalized) {
          negative.push(normalized);
        }
      } else {
        const normalized = normalizeMatcherCandidateLiteral(candidate);
        if (normalized) {
          positive.push(normalized);
        }
      }
    }
    return { positive, negative };
  };

  const katakanaToHiragana = (value) => {
    return Array.from(`${value ?? ""}`).map((char) => {
      const codePoint = char.codePointAt(0);
      if (codePoint >= 0x30a1 && codePoint <= 0x30f6) {
        return String.fromCodePoint(codePoint - 0x60);
      }
      return char;
    }).join("");
  };

  const normalizeKanaForMatch = (value) => katakanaToHiragana(value);

  const decodeEscapedLiteral = (value) => {
    const source = tokenizeEscapes(`${value ?? ""}`);
    let output = "";

    for (let index = 0; index < source.length; index += 1) {
      const char = source[index];
      if (char === ESCAPE_SENTINEL && index + 1 < source.length) {
        output += source[index + 1];
        index += 1;
        continue;
      }
      output += char;
    }

    return output;
  };

  const hasWildcard = (value) => {
    const text = tokenizeEscapes(`${value ?? ""}`);
    for (let index = 0; index < text.length; index += 1) {
      if (text[index] === "*" && text[index - 1] !== ESCAPE_SENTINEL) {
        return true;
      }
    }
    return false;
  };

  const escapeRegex = (value) => {
    return `${value ?? ""}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  };

  const compileWildcardPattern = (pattern, options = {}) => {
    const source = tokenizeEscapes(`${pattern ?? ""}`);
    const anchored = options.anchored !== false;
    let regexSource = anchored ? "^" : "";
    let captureCount = 0;

    for (let index = 0; index < source.length; index += 1) {
      const char = source[index];
      if (char === ESCAPE_SENTINEL && index + 1 < source.length) {
        regexSource += escapeRegex(source[index + 1]);
        index += 1;
        continue;
      }
      if (char === "*") {
        regexSource += "(.*?)";
        captureCount += 1;
        continue;
      }
      regexSource += escapeRegex(char);
    }

    if (anchored) {
      regexSource += "$";
    }

    const flags = options.flags ?? "u";
    return {
      pattern: `${pattern ?? ""}`,
      captureCount,
      regex: new RegExp(regexSource, flags)
    };
  };

  const matchWildcardPattern = (value, pattern, options = {}) => {
    const sourceValue = `${value ?? ""}`;
    const sourcePattern = `${pattern ?? ""}`;
    const normalizedValue = options.kanaInsensitive
      ? normalizeKanaForMatch(sourceValue)
      : sourceValue;
    const normalizedPattern = options.kanaInsensitive
      ? normalizeKanaForMatch(sourcePattern)
      : sourcePattern;

    if (!hasWildcard(pattern)) {
      const literalPattern = decodeEscapedLiteral(normalizedPattern);
      return normalizedValue === literalPattern
        ? { matched: true, captures: [], pattern: literalPattern }
        : null;
    }

    const compiled = compileWildcardPattern(normalizedPattern, {
      flags: options.preserveCaptures ? "du" : "u"
    });
    const match = normalizedValue.match(compiled.regex);
    if (!match) {
      return null;
    }

    const captures = options.preserveCaptures && match.indices
      ? match.indices.slice(1).map((range) => {
        if (!range) {
          return "";
        }
        return sourceValue.slice(range[0], range[1]);
      })
      : match.slice(1);

    return {
      matched: true,
      captures,
      pattern
    };
  };

  const applyWildcardReplacement = (template, captures = []) => {
    const source = tokenizeEscapes(`${template ?? ""}`);
    let output = "";
    let captureIndex = 0;

    for (let index = 0; index < source.length; index += 1) {
      const char = source[index];
      if (char === ESCAPE_SENTINEL && index + 1 < source.length) {
        output += source[index + 1];
        index += 1;
        continue;
      }
      if (char === "*") {
        output += `${captures[captureIndex] ?? ""}`;
        captureIndex += 1;
        continue;
      }
      output += char;
    }

    return output;
  };

  const replaceWildcardPattern = (text, pattern, replacement, options = {}) => {
    const sourceText = `${text ?? ""}`;
    const sourcePattern = `${pattern ?? ""}`;
    const normalizedText = options.kanaInsensitive
      ? normalizeKanaForMatch(sourceText)
      : sourceText;
    const normalizedPattern = options.kanaInsensitive
      ? normalizeKanaForMatch(sourcePattern)
      : sourcePattern;

    if (!hasWildcard(sourcePattern)) {
      const literalReplacement = applyWildcardReplacement(replacement, []);
      const literalPattern = decodeEscapedLiteral(normalizedPattern);
      if (!options.kanaInsensitive) {
        return sourceText.split(literalPattern).join(literalReplacement);
      }

      let output = "";
      let cursor = 0;
      let matchIndex = normalizedText.indexOf(literalPattern);
      while (matchIndex >= 0) {
        output += sourceText.slice(cursor, matchIndex);
        output += literalReplacement;
        cursor = matchIndex + literalPattern.length;
        matchIndex = normalizedText.indexOf(literalPattern, cursor);
      }
      return output + sourceText.slice(cursor);
    }

    const compiled = compileWildcardPattern(normalizedPattern, { anchored: false, flags: "gdu" });
    let output = "";
    let cursor = 0;
    for (const match of normalizedText.matchAll(compiled.regex)) {
      const range = match.indices?.[0];
      if (!range || range[0] < cursor) {
        continue;
      }
      const captures = match.indices.slice(1, 1 + compiled.captureCount).map((captureRange) => {
        if (!captureRange) {
          return "";
        }
        return sourceText.slice(captureRange[0], captureRange[1]);
      });
      output += sourceText.slice(cursor, range[0]);
      output += applyWildcardReplacement(replacement, captures);
      cursor = range[1];
      if (range[0] === range[1]) {
        cursor += 1;
      }
    }
    return output + sourceText.slice(cursor);
  };

  const normalizePhraseRuleRecord = (from, rawRule) => {
    const isArrayRegexRule = Array.isArray(rawRule) && rawRule[3] === true;
    const fromCandidates = isArrayRegexRule
      ? [`${from ?? ""}`.trim()].filter(Boolean)
      : splitMatchCandidates(from);

    if (typeof rawRule === "string") {
      const candidates = normalizeReplacementCandidates(rawRule, false, rawRule);
      return {
        from: fromCandidates[0] ?? from,
        from_options: fromCandidates,
        to: candidates[0] ?? "",
        candidates,
        priority: 0,
        enabled: true,
        regex: false
      };
    }

    if (Array.isArray(rawRule)) {
      const candidates = normalizeReplacementCandidates(rawRule[0], isArrayRegexRule, rawRule[0]);
      return {
        from: fromCandidates[0] ?? from,
        from_options: fromCandidates,
        to: candidates[0] ?? "",
        candidates,
        priority: Number.isFinite(rawRule[1]) ? rawRule[1] : Number(rawRule[1]) || 0,
        enabled: rawRule[2] !== false,
        regex: rawRule[3] === true
      };
    }

    if (rawRule && typeof rawRule === "object") {
      const isRegexRule = rawRule.regex === true || rawRule.is_regex === true;
      const candidates = normalizeReplacementCandidates(rawRule.candidates ?? rawRule.to, isRegexRule, rawRule.to);
      const ruleFromCandidates = isRegexRule
        ? [`${rawRule.from ?? from ?? ""}`.trim()].filter(Boolean)
        : splitMatchCandidates(rawRule.from ?? from ?? "");
      return {
        ...rawRule,
        from: ruleFromCandidates[0] ?? `${rawRule.from ?? from ?? ""}`,
        from_options: ruleFromCandidates,
        to: candidates[0] ?? `${rawRule.to ?? ""}`,
        candidates,
        priority: Number.isFinite(rawRule.priority) ? rawRule.priority : Number(rawRule.priority) || 0,
        enabled: rawRule.enabled !== false,
        regex: rawRule.regex === true || rawRule.is_regex === true
      };
    }

    return null;
  };

  const normalizePhraseRulesInput = (rules) => {
    if (Array.isArray(rules)) {
      return rules
        .map((rule) => {
          if (Array.isArray(rule)) {
            return normalizePhraseRuleRecord(rule[0], [rule[1], rule[2], rule[3]]);
          }

          return normalizePhraseRuleRecord(rule?.from ?? "", rule);
        })
        .filter((rule) => rule && rule.from && rule.to);
    }

    if (rules && typeof rules === "object") {
      return Object.entries(rules)
        .map(([from, rawRule]) => normalizePhraseRuleRecord(from, rawRule))
        .filter((rule) => rule && rule.from && rule.to);
    }

    return [];
  };

  const mapConditionFields = (condition) => {
    if (!condition || typeof condition !== "object" || Array.isArray(condition)) {
      return condition;
    }

    return {
      surface_form: condition.surface_form ?? condition.surface,
      basic_form: condition.basic_form ?? condition.basic,
      pos: condition.pos,
      pos_detail_1: condition.pos_detail_1 ?? condition.pos1,
      pos_detail_2: condition.pos_detail_2 ?? condition.pos2,
      pos_detail_3: condition.pos_detail_3 ?? condition.pos3,
      conjugated_type: condition.conjugated_type ?? condition.ctype,
      conjugated_form: condition.conjugated_form ?? condition.cform,
      reading: condition.reading,
      pronunciation: condition.pronunciation,
      word_type: condition.word_type,
      sequence: Array.isArray(condition.sequence) ? condition.sequence.map(mapConditionFields) : condition.sequence
    };
  };

  const splitNodeEntries = (entries, fallbackPriority = 10) => {
    const replaceRules = [];

    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!entry || typeof entry !== "object") {
        continue;
      }

      const sequenceLabel = Array.isArray(entry.sequence)
        ? entry.sequence
            .map((token) => `${token?.surface ?? token?.basic ?? "*"}`.trim())
            .filter(Boolean)
            .join(" ")
        : "";
      const from = `${entry.from ?? sequenceLabel ?? ""}`.trim();
      const to = `${entry.to ?? ""}`.trim();
      if (!from || !to) {
        continue;
      }

      const isRegexRule = entry.regex === true || entry.is_regex === true;
      const fromOptions = isRegexRule
        ? [from]
        : splitMatchCandidates(entry.from_options ?? entry.from ?? from);

      replaceRules.push({
        id: `${entry.id ?? ""}`.trim() || undefined,
        type: `${entry.type ?? "replace-rule"}`,
        from: fromOptions[0] ?? from,
        from_options: fromOptions,
        to,
        raw: { ...entry },
        candidates: normalizeReplacementCandidates(to, isRegexRule, to),
        regex: entry.regex === true || entry.is_regex === true,
        priority: Number.isFinite(entry.priority) ? entry.priority : Number(entry.priority) || fallbackPriority,
        enabled: entry.enabled !== false,
        match_target: entry.match_target ?? entry.matchTarget ?? null,
        match_options: entry.match_options && typeof entry.match_options === "object"
          ? { ...entry.match_options }
          : null,
        conditions: entry.conditions ?? null,
        sequence: Array.isArray(entry.sequence) ? entry.sequence.map(mapConditionFields) : (entry.sequence ?? null),
        character_map: entry.character_map ?? null
      });
    }

    return replaceRules;
  };

  const normalizeDictionaryNode = (node, fallbackId = "group", fallbackLabel = "Group") => {
    const fallbackPriority = Number.isFinite(node?.character_map_priority)
      ? node.character_map_priority
      : Number(node?.character_map_priority) || 10;
    const directEntries = splitNodeEntries(node?.entries, fallbackPriority);
    const directRules = splitNodeEntries(node?.rules, fallbackPriority);
    const legacyEntries = [
      ...normalizePhraseRulesInput(node?.phrase_rules).map((rule) => ({
        ...rule,
        type: "replace-rule",
        regex: rule.regex === true
      })),
      ...normalizePhraseRulesInput(node?.replace_rules).map((rule) => ({
        ...rule,
        type: "replace-rule",
        regex: rule.regex === true
      })),
      ...(
        node?.character_map &&
        typeof node.character_map === "object" &&
        !Array.isArray(node.character_map)
      ? Object.entries(node.character_map)
        .filter(([from, to]) => Boolean(from) && Boolean(to) && from !== to)
        .map(([from, to]) => ({
          type: "replace-rule",
          from,
          to,
          candidates: [to],
          regex: false,
          priority: fallbackPriority,
          enabled: true
        }))
      : [])
    ];

    const childSource = Array.isArray(node?.children) && node.children.length > 0
      ? node.children
      : Array.isArray(node?.groups) && node.groups.length > 0
        ? node.groups
        : [];

    return {
      id: `${node?.id ?? fallbackId}`.trim() || fallbackId,
      label: `${node?.label ?? fallbackLabel}`.trim() || fallbackLabel,
      enabled: node?.enabled !== false,
      settings: node?.settings && typeof node.settings === "object" && !Array.isArray(node.settings)
        ? { ...node.settings }
        : null,
      entries: directEntries.length > 0 ? directEntries : (directRules.length > 0 ? directRules : legacyEntries),
      children: childSource.map((child, index) => {
        return normalizeDictionaryNode(child, `${fallbackId}-${index + 1}`, `${fallbackLabel} ${index + 1}`);
      })
    };
  };

  const HIRAGANA_START = 0x3040;
  const HIRAGANA_END = 0x309f;
  const KATAKANA_START = 0x30a0;
  const KATAKANA_END = 0x30ff;
  const KATAKANA_PHONETIC_START = 0x31f0;
  const KATAKANA_PHONETIC_END = 0x31ff;
  const HALF_KATAKANA_START = 0xff66;
  const HALF_KATAKANA_END = 0xff9d;
  const CJK_START = 0x4e00;
  const CJK_END = 0x9fff;
  const CJK_EXT_A_START = 0x3400;
  const CJK_EXT_A_END = 0x4dbf;
  const KANJI_ITERATION = new Set(["々", "〆", "〇", "ヶ"]);

  const GODAN_STAGE4_SUFFIXES = {
    "う": { basic: "う", mizen: "わ", renyou: "い", katei: "え", meirei: "え", volitional: "おう" },
    "く": { basic: "く", mizen: "か", renyou: "き", katei: "け", meirei: "け", volitional: "こう" },
    "ぐ": { basic: "ぐ", mizen: "が", renyou: "ぎ", katei: "げ", meirei: "げ", volitional: "ごう" },
    "す": { basic: "す", mizen: "さ", renyou: "し", katei: "せ", meirei: "せ", volitional: "そう" },
    "つ": { basic: "つ", mizen: "た", renyou: "ち", katei: "て", meirei: "て", volitional: "とう" },
    "ぬ": { basic: "ぬ", mizen: "な", renyou: "に", katei: "ね", meirei: "ね", volitional: "のう" },
    "ぶ": { basic: "ぶ", mizen: "ば", renyou: "び", katei: "べ", meirei: "べ", volitional: "ぼう" },
    "む": { basic: "む", mizen: "ま", renyou: "み", katei: "め", meirei: "め", volitional: "もう" },
    "る": { basic: "る", mizen: "ら", renyou: "り", katei: "れ", meirei: "れ", volitional: "ろう" }
  };

  const getCodePoint = (char) => {
    return typeof char === "string" && char.length > 0
      ? char.codePointAt(0)
      : null;
  };

  const isHiraganaChar = (char) => {
    const codePoint = getCodePoint(char);
    return codePoint !== null && codePoint >= HIRAGANA_START && codePoint <= HIRAGANA_END;
  };

  const isKatakanaChar = (char) => {
    const codePoint = getCodePoint(char);
    if (codePoint === null) {
      return false;
    }

    return (
      (codePoint >= KATAKANA_START && codePoint <= KATAKANA_END) ||
      (codePoint >= KATAKANA_PHONETIC_START && codePoint <= KATAKANA_PHONETIC_END) ||
      (codePoint >= HALF_KATAKANA_START && codePoint <= HALF_KATAKANA_END)
    );
  };

  const isKanaChar = (char) => {
    return isHiraganaChar(char) || isKatakanaChar(char);
  };

  const isKanjiChar = (char) => {
    if (KANJI_ITERATION.has(char)) {
      return true;
    }

    const codePoint = getCodePoint(char);
    if (codePoint === null) {
      return false;
    }

    return (
      (codePoint >= CJK_START && codePoint <= CJK_END) ||
      (codePoint >= CJK_EXT_A_START && codePoint <= CJK_EXT_A_END)
    );
  };

  const containsKanji = (value) => {
    return Array.from(`${value ?? ""}`).some((char) => isKanjiChar(char));
  };

  const containsKana = (value) => {
    return Array.from(`${value ?? ""}`).some((char) => isKanaChar(char));
  };

  const splitTrailingKana = (value) => {
    const text = `${value ?? ""}`;
    const characters = Array.from(text);
    let splitIndex = characters.length;

    while (splitIndex > 0 && isKanaChar(characters[splitIndex - 1])) {
      splitIndex -= 1;
    }

    return {
      stem: characters.slice(0, splitIndex).join(""),
      okurigana: characters.slice(splitIndex).join("")
    };
  };

  const hasKanjiWithTrailingKana = (value) => {
    const { stem, okurigana } = splitTrailingKana(value);
    return Boolean(okurigana) && containsKanji(stem);
  };

  const splitKanjiKanaSegments = (value) => {
    const characters = Array.from(`${value ?? ""}`);
    if (characters.length === 0) {
      return [];
    }

    const segments = [];
    let current = characters[0];

    for (let index = 1; index < characters.length; index += 1) {
      const previousChar = characters[index - 1];
      const currentChar = characters[index];
      const startsNewSegment = isKanjiChar(currentChar) && isKanaChar(previousChar);

      if (startsNewSegment) {
        segments.push(current);
        current = currentChar;
        continue;
      }

      current += currentChar;
    }

    if (current) {
      segments.push(current);
    }

    return segments;
  };

  const isKatakanaOnlyText = (value) => {
    const characters = Array.from(`${value ?? ""}`);
    return characters.length > 0 && characters.every((char) => isKatakanaChar(char) || char === "ー");
  };

  const hasTrailingKatakanaLongVowel = (value) => {
    const text = `${value ?? ""}`;
    return text.endsWith("ー") && isKatakanaOnlyText(text);
  };

  const isVerbToken = (token) => {
    return token?.pos === "動詞";
  };

  const isSahenVerbToken = (token) => {
    if (!isVerbToken(token)) {
      return false;
    }

    const basicForm = `${token?.basic_form ?? ""}`;
    const conjugatedType = `${token?.conjugated_type ?? ""}`;
    return basicForm === "する" || conjugatedType.includes("サ変");
  };

  const isIchidanVerbToken = (token) => {
    if (!isVerbToken(token)) {
      return false;
    }

    return `${token?.conjugated_type ?? ""}`.includes("一段");
  };

  const isGodanVerbToken = (token) => {
    if (!isVerbToken(token)) {
      return false;
    }

    return `${token?.conjugated_type ?? ""}`.includes("五段");
  };

  const isRenyouTaTeVerbToken = (token) => {
    const conjugatedForm = `${token?.conjugated_form ?? ""}`;
    return conjugatedForm.includes("タ接続") || conjugatedForm.includes("テ接続");
  };

  const isRenyouGeneralVerbToken = (token) => {
    if (!isVerbToken(token)) {
      return false;
    }

    const conjugatedForm = `${token?.conjugated_form ?? ""}`;
    return conjugatedForm.includes("連用") && !isRenyouTaTeVerbToken(token);
  };

  const getGodanStage4SuffixSet = (tokenOrBasicForm) => {
    const basicForm = typeof tokenOrBasicForm === "string"
      ? tokenOrBasicForm
      : `${tokenOrBasicForm?.basic_form ?? ""}`;
    const characters = Array.from(basicForm);
    const ending = characters.length > 0 ? characters[characters.length - 1] : "";
    return GODAN_STAGE4_SUFFIXES[ending] ?? null;
  };

  const getStage4MinimalVerbSuffix = (token, options = {}) => {
    if (!token || typeof token !== "object") {
      return null;
    }

    const surface = `${token.surface_form ?? ""}`;
    const trailing = splitTrailingKana(surface).okurigana;
    const conjugatedForm = `${token.conjugated_form ?? ""}`;

    if (isSahenVerbToken(token)) {
      if (conjugatedForm.includes("仮定") || conjugatedForm.includes("命令")) {
        return "せ";
      }
      if (conjugatedForm.includes("基本") || conjugatedForm.includes("連体")) {
        return "す";
      }
      return null;
    }

    if (isIchidanVerbToken(token)) {
      if (options.compressRenyou && isRenyouGeneralVerbToken(token)) {
        return "";
      }
      return trailing;
    }

    if (!isGodanVerbToken(token)) {
      return trailing;
    }

    if (isRenyouTaTeVerbToken(token)) {
      return trailing;
    }

    const suffixSet = getGodanStage4SuffixSet(token);
    if (!suffixSet) {
      return trailing;
    }

    if (conjugatedForm.includes("未然")) {
      return suffixSet.mizen;
    }
    if (conjugatedForm.includes("連用")) {
      return options.compressRenyou ? "" : suffixSet.renyou;
    }
    if (conjugatedForm.includes("仮定")) {
      return suffixSet.katei;
    }
    if (conjugatedForm.includes("命令")) {
      return suffixSet.meirei;
    }
    if (conjugatedForm.includes("意志") || conjugatedForm.includes("推量")) {
      return suffixSet.volitional;
    }
    if (conjugatedForm.includes("基本") || conjugatedForm.includes("連体")) {
      return suffixSet.basic;
    }

    return trailing;
  };

  return {
    splitCommaSeparatedValues,
    splitDelimitedRow,
    splitMatchCandidates,
    splitReplacementCandidates,
    normalizeReplacementCandidates,
    DEFAULT_RUBY_MARKERS,
    normalizeRubyMarkers,
    normalizeRubyRuntimeSettings,
    normalizePageRubySettings,
    resolveEffectiveRubySettings,
    areRubyMarkersEqual,
    normalizeNarouRubyText,
    parseRubySegments,
    parseRenderableRubySegments,
    hasRubySegments,
    inspectRubyPairLimits,
    splitPositiveNegativeCandidates,
    isNegativeMatchCandidate,
    normalizeMatcherCandidateLiteral,
    expandRegexReplacementTemplate,
    katakanaToHiragana,
    normalizeKanaForMatch,
    hasWildcard,
    compileWildcardPattern,
    matchWildcardPattern,
    applyWildcardReplacement,
    replaceWildcardPattern,
    normalizePhraseRuleRecord,
    normalizePhraseRulesInput,
    splitNodeEntries,
    normalizeDictionaryNode,
    isKatakanaChar,
    isKanaChar,
    isKanjiChar,
    containsKanji,
    containsKana,
    splitTrailingKana,
    hasKanjiWithTrailingKana,
    splitKanjiKanaSegments,
    isKatakanaOnlyText,
    hasTrailingKatakanaLongVowel,
    isVerbToken,
    isSahenVerbToken,
    isIchidanVerbToken,
    isGodanVerbToken,
    isRenyouGeneralVerbToken,
    isRenyouTaTeVerbToken,
    getGodanStage4SuffixSet,
    getStage4MinimalVerbSuffix
  };
});
