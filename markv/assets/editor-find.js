(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.MarkVEditorFind = api;
})(typeof globalThis !== "undefined" ? globalThis : window, function () {
  "use strict";

  // ponytail: capped so a one-letter query on a huge file stays responsive;
  // raise it or page results if real documents hit the cap.
  const MAX_MATCHES = 10000;

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function buildRegExp(query, options, global) {
    const opts = options || {};
    const source = opts.regex ? String(query) : escapeRegExp(query);
    const flags = (global ? "g" : "") + (opts.caseSensitive ? "" : "i") + (opts.regex ? "m" : "");
    try {
      return { re: new RegExp(source, flags), error: null };
    } catch (error) {
      return { re: null, error: error && error.message ? error.message : "Invalid pattern" };
    }
  }

  function findMatches(text, query, options) {
    if (!query) return { matches: [], error: null };
    const built = buildRegExp(query, options, true);
    if (!built.re) return { matches: [], error: built.error };
    const value = String(text || "");
    const matches = [];
    let match;
    while (matches.length < MAX_MATCHES && (match = built.re.exec(value))) {
      if (match[0].length === 0) {
        // Zero-length hits (^, \b, a*) can't be selected or replaced.
        built.re.lastIndex += 1;
        continue;
      }
      matches.push({ start: match.index, end: match.index + match[0].length });
    }
    return { matches: matches, error: null };
  }

  function nextMatchIndex(matches, caret, direction) {
    if (!matches || !matches.length) return -1;
    if (direction < 0) {
      for (let index = matches.length - 1; index >= 0; index -= 1) {
        if (matches[index].end <= caret) return index;
      }
      return matches.length - 1;
    }
    for (let index = 0; index < matches.length; index += 1) {
      if (matches[index].start >= caret) return index;
    }
    return 0;
  }

  function expandRegexReplacement(rep, match, source) {
    if (rep.indexOf("$") === -1) return rep;
    const groupCount = match.length - 1;
    const groups = match.groups;
    let out = "";
    let index = 0;
    while (index < rep.length) {
      const dollar = rep.indexOf("$", index);
      if (dollar === -1) {
        out += rep.slice(index);
        break;
      }
      out += rep.slice(index, dollar);
      if (dollar + 1 >= rep.length) {
        out += "$";
        break;
      }
      const next = rep[dollar + 1];
      if (next === "$") {
        out += "$";
        index = dollar + 2;
      } else if (next === "&") {
        out += match[0];
        index = dollar + 2;
      } else if (next === "`") {
        out += source.slice(0, match.index);
        index = dollar + 2;
      } else if (next === "'") {
        out += source.slice(match.index + match[0].length);
        index = dollar + 2;
      } else if (next >= "0" && next <= "9") {
        const twoDigits =
          dollar + 2 < rep.length &&
          rep[dollar + 2] >= "0" &&
          rep[dollar + 2] <= "9"
            ? Number(rep.slice(dollar + 1, dollar + 3))
            : 0;
        const oneDigit = Number(next);
        if (twoDigits >= 1 && twoDigits <= groupCount) {
          out += match[twoDigits] != null ? match[twoDigits] : "";
          index = dollar + 3;
        } else if (oneDigit >= 1 && oneDigit <= groupCount) {
          out += match[oneDigit] != null ? match[oneDigit] : "";
          index = dollar + 2;
        } else {
          out += "$" + next;
          index = dollar + 2;
        }
      } else if (next === "<") {
        const close = rep.indexOf(">", dollar + 2);
        if (groups === undefined || close === -1) {
          out += "$<";
          index = dollar + 2;
        } else {
          const name = rep.slice(dollar + 2, close);
          out += groups[name] != null ? groups[name] : "";
          index = close + 1;
        }
      } else {
        out += "$" + next;
        index = dollar + 2;
      }
    }
    return out;
  }

  // Expands $1, $& and friends by matching at the match's own position
  // in the full text, so lookarounds see their context without copying source.
  function replacementFor(text, match, query, replacement, options) {
    const value = String(replacement == null ? "" : replacement);
    if (!(options && options.regex)) return value;
    if (value.indexOf("$") === -1) return value;
    const built = buildRegExp(query, options, false);
    if (!built.re) return value;
    const source = String(text);
    const sticky = new RegExp(built.re.source, built.re.flags + "y");
    sticky.lastIndex = match.start;
    const execMatch = sticky.exec(source);
    if (!execMatch) return value;
    return expandRegexReplacement(value, execMatch, source);
  }

  function replaceAllMatches(text, query, replacement, options) {
    const value = String(text || "");
    if (!query) {
      return { start: 0, end: 0, text: "", count: 0, error: null };
    }
    const built = buildRegExp(query, options, true);
    if (!built.re) {
      return { start: 0, end: 0, text: "", count: 0, error: built.error };
    }
    const repValue = String(replacement == null ? "" : replacement);
    const isRegex = Boolean(options && options.regex);
    const hasDollar = isRegex && repValue.indexOf("$") !== -1;

    let count = 0;
    let firstStart = -1;
    let lastEnd = -1;
    const chunks = [];
    let match;

    while (count < MAX_MATCHES && (match = built.re.exec(value))) {
      if (match[0].length === 0) {
        built.re.lastIndex += 1;
        continue;
      }
      const matchStart = match.index;
      const matchEnd = matchStart + match[0].length;
      if (count === 0) {
        firstStart = matchStart;
      } else if (matchStart > lastEnd) {
        chunks.push(value.slice(lastEnd, matchStart));
      }
      chunks.push(
        hasDollar ? expandRegexReplacement(repValue, match, value) : repValue,
      );
      lastEnd = matchEnd;
      count += 1;
    }

    if (!count) {
      return { start: 0, end: 0, text: "", count: 0, error: null };
    }
    return {
      start: firstStart,
      end: lastEnd,
      text: chunks.join(""),
      count: count,
      error: null,
    };
  }

  return {
    MAX_MATCHES: MAX_MATCHES,
    findMatches: findMatches,
    nextMatchIndex: nextMatchIndex,
    replaceAllMatches: replaceAllMatches,
    replacementFor: replacementFor,
  };
});
