(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.MarkVCommandPaletteCore = api;
})(typeof globalThis !== "undefined" ? globalThis : window, function () {
  "use strict";

  const GROUP_ORDER = ["command", "file", "draft"];
  const DEFAULT_LIMIT = 80;
  const fieldCache = typeof WeakMap === "function" ? new WeakMap() : null;
  const itemFieldsCache = typeof WeakMap === "function" ? new WeakMap() : null;
  const TITLE_COLLATOR =
    typeof Intl !== "undefined" && typeof Intl.Collator === "function"
      ? new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
      : null;

  function normalizeSearchValue(value) {
    return String(value || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function tokenizeQuery(query) {
    const normalized = normalizeSearchValue(query);
    return normalized ? normalized.split(/\s+/) : [];
  }

  function fuzzyContains(haystack, needle) {
    if (!needle) return true;
    let offset = 0;
    for (let index = 0; index < needle.length; index += 1) {
      offset = haystack.indexOf(needle[index], offset);
      if (offset === -1) return false;
      offset += 1;
    }
    return true;
  }

  function getGroupRank(type) {
    const index = GROUP_ORDER.indexOf(type);
    return index === -1 ? GROUP_ORDER.length : index;
  }

  function getItemSearchFields(item) {
    if (item && Array.isArray(item.searchFields) && item.searchFields.length) {
      return item.searchFields;
    }

    const title = item && item.title;
    const subtitle = item && item.subtitle;
    const keywords = Array.isArray(item && item.keywords)
      ? item.keywords.join(" ")
      : "";

    if (itemFieldsCache && item && typeof item === "object") {
      const cached = itemFieldsCache.get(item);
      if (
        cached &&
        cached.title === title &&
        cached.subtitle === subtitle &&
        cached.keywords === keywords
      ) {
        return cached.fields;
      }
      const fields = [
        { value: title, weight: 70 },
        { value: subtitle, weight: 38 },
        { value: keywords, weight: 30 },
      ];
      itemFieldsCache.set(item, {
        title: title,
        subtitle: subtitle,
        keywords: keywords,
        fields: fields,
      });
      return fields;
    }

    return [
      { value: title, weight: 70 },
      { value: subtitle, weight: 38 },
      { value: keywords, weight: 30 },
    ];
  }

  function getPreparedField(field) {
    if (!field || typeof field !== "object") {
      const norm = normalizeSearchValue(field);
      return {
        norm: norm,
        words: norm ? norm.split(/\s+/) : [],
        weight: 1,
      };
    }
    const raw = field.value;
    const weight = Number(field.weight) || 1;
    if (fieldCache) {
      const cached = fieldCache.get(field);
      if (cached && cached.raw === raw && cached.weight === weight) {
        return cached;
      }
    }
    const norm = normalizeSearchValue(raw);
    const prepared = {
      raw: raw,
      norm: norm,
      words: norm ? norm.split(/\s+/) : [],
      weight: weight,
    };
    if (fieldCache) fieldCache.set(field, prepared);
    return prepared;
  }

  function scoreField(field, token) {
    const prepared = getPreparedField(field);
    const value = prepared.norm;
    if (!value) return 0;
    const weight = prepared.weight;
    const words = prepared.words;

    if (value === token) return weight + 140;
    for (let i = 0; i < words.length; i += 1) {
      if (words[i] === token) return weight + 110;
    }
    if (value.startsWith(token)) return weight + 96;
    for (let i = 0; i < words.length; i += 1) {
      if (words[i].startsWith(token)) return weight + 72;
    }
    if (value.includes(token)) return weight + 44;
    if (token.length >= 3 && fuzzyContains(value, token)) return weight + 20;
    return 0;
  }

  function scorePaletteItemWithTokens(item, tokens) {
    if (!tokens.length) {
      return item && item.defaultVisible !== false
        ? 10000 - (Number(item.defaultRank) || 500)
        : 0;
    }

    const fields = getItemSearchFields(item);
    let total = 0;
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      let tokenScore = 0;
      for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex += 1) {
        const candidate = scoreField(fields[fieldIndex], token);
        if (candidate > tokenScore) tokenScore = candidate;
      }
      if (!tokenScore) return 0;
      total += tokenScore;
    }

    return total + Math.max(0, 12 - getGroupRank(item && item.type));
  }

  function scorePaletteItem(item, query) {
    return scorePaletteItemWithTokens(item, tokenizeQuery(query));
  }

  function comparePaletteItems(a, b, query) {
    const scoreDelta = b.score - a.score;
    if (scoreDelta) return scoreDelta;

    const groupDelta =
      getGroupRank(a.item && a.item.type) - getGroupRank(b.item && b.item.type);
    if (groupDelta) return groupDelta;

    const rankDelta =
      (Number(a.item && a.item.defaultRank) || 500) -
      (Number(b.item && b.item.defaultRank) || 500);
    if (rankDelta) return rankDelta;

    const titleA = String((a.item && a.item.title) || "");
    const titleB = String((b.item && b.item.title) || "");
    if (TITLE_COLLATOR) {
      return TITLE_COLLATOR.compare(titleA, titleB);
    }
    return titleA.localeCompare(titleB, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  }

  function mergeRanges(ranges) {
    const sorted = ranges
      .filter(function (range) {
        return range && range.start >= 0 && range.end > range.start;
      })
      .sort(function (a, b) {
        return a.start - b.start || a.end - b.end;
      });
    const merged = [];
    sorted.forEach(function (range) {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end) {
        last.end = Math.max(last.end, range.end);
      } else {
        merged.push({ start: range.start, end: range.end });
      }
    });
    return merged;
  }

  function getLiteralMatchRangesWithTokens(text, tokens) {
    if (!tokens.length) return [];
    const source = String(text || "");
    if (!source) return [];
    const lower = source.toLowerCase();
    const ranges = [];

    for (let t = 0; t < tokens.length; t += 1) {
      const token = tokens[t];
      if (!token) continue;
      let offset = 0;
      while (offset < lower.length) {
        const index = lower.indexOf(token, offset);
        if (index === -1) break;
        ranges.push({ start: index, end: index + token.length });
        offset = index + Math.max(1, token.length);
      }
    }

    return ranges.length ? mergeRanges(ranges) : [];
  }

  function getLiteralMatchRanges(text, query) {
    return getLiteralMatchRangesWithTokens(text, tokenizeQuery(query));
  }

  function decorateResultWithTokens(item, score, tokens) {
    return {
      item: item,
      score: score,
      matches: {
        title: getLiteralMatchRangesWithTokens(item && item.title, tokens),
        subtitle: getLiteralMatchRangesWithTokens(item && item.subtitle, tokens),
      },
    };
  }

  function filterPaletteItems(items, query, options) {
    const list = Array.isArray(items) ? items : [];
    const opts = options || {};
    const limit = Number(opts.limit) > 0 ? Number(opts.limit) : DEFAULT_LIMIT;
    const tokens = tokenizeQuery(query);
    const scored = [];

    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      const score = scorePaletteItemWithTokens(item, tokens);
      if (score <= 0) continue;
      scored.push({ item: item, score: score });
    }

    scored.sort(function (a, b) {
      return comparePaletteItems(a, b, query);
    });

    const sliced = scored.slice(0, limit);
    const results = new Array(sliced.length);
    for (let i = 0; i < sliced.length; i += 1) {
      results[i] = decorateResultWithTokens(
        sliced[i].item,
        sliced[i].score,
        tokens,
      );
    }
    return results;
  }

  function groupPaletteResults(results) {
    const buckets = new Map();
    (Array.isArray(results) ? results : []).forEach(function (result) {
      const item = result && result.item ? result.item : {};
      const key = item.type || "command";
      if (!buckets.has(key)) {
        buckets.set(key, {
          type: key,
          title: item.groupLabel || key,
          results: [],
        });
      }
      buckets.get(key).results.push(result);
    });

    return Array.from(buckets.values()).sort(function (a, b) {
      return getGroupRank(a.type) - getGroupRank(b.type);
    });
  }

  function groupPaletteResultsInScoredOrder(results) {
    const groups = [];
    let activeGroup = null;
    (Array.isArray(results) ? results : []).forEach(function (result) {
      const item = result && result.item ? result.item : {};
      const key = item.type || "command";
      if (!activeGroup || activeGroup.type !== key) {
        activeGroup = {
          type: key,
          title: item.groupLabel || key,
          results: [],
        };
        groups.push(activeGroup);
      }
      activeGroup.results.push(result);
    });
    return groups;
  }

  function groupPaletteResultsForDisplay(results, query) {
    return String(query || "").trim()
      ? groupPaletteResultsInScoredOrder(results)
      : groupPaletteResults(results);
  }

  function clampActiveIndex(index, count) {
    const length = Math.max(0, Number(count) || 0);
    if (!length) return -1;
    const value = Number(index);
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(length - 1, value));
  }

  function reducePaletteKeyboard(state, key, resultCount) {
    const source = state && typeof state === "object" ? state : {};
    const count = Math.max(0, Number(resultCount) || 0);
    const active = clampActiveIndex(source.activeIndex, count);
    const query = String(source.query || "");

    if (key === "Escape") {
      return query
        ? { action: "clear", activeIndex: active, query: "" }
        : { action: "close", activeIndex: active, query: query };
    }

    if (!count) {
      return { action: "none", activeIndex: -1, query: query };
    }

    if (key === "ArrowDown") {
      return {
        action: "navigate",
        activeIndex: active === -1 ? 0 : (active + 1) % count,
        query: query,
      };
    }
    if (key === "ArrowUp") {
      return {
        action: "navigate",
        activeIndex: active === -1 ? count - 1 : (active - 1 + count) % count,
        query: query,
      };
    }
    if (key === "Home") {
      return { action: "navigate", activeIndex: 0, query: query };
    }
    if (key === "End") {
      return { action: "navigate", activeIndex: count - 1, query: query };
    }
    if (key === "Enter") {
      return { action: "execute", activeIndex: active, query: query };
    }

    return { action: "none", activeIndex: active, query: query };
  }

  function getPaletteActionState(item) {
    if (!item) return { action: "none", reason: "" };
    if (item.disabled) {
      return {
        action: "disabled",
        reason: item.disabledReason || "This action is unavailable right now.",
      };
    }
    return { action: "execute", reason: "" };
  }

  return {
    GROUP_ORDER: GROUP_ORDER.slice(),
    clampActiveIndex: clampActiveIndex,
    filterPaletteItems: filterPaletteItems,
    fuzzyContains: fuzzyContains,
    getLiteralMatchRanges: getLiteralMatchRanges,
    getPaletteActionState: getPaletteActionState,
    groupPaletteResultsForDisplay: groupPaletteResultsForDisplay,
    groupPaletteResults: groupPaletteResults,
    normalizeSearchValue: normalizeSearchValue,
    reducePaletteKeyboard: reducePaletteKeyboard,
    scorePaletteItem: scorePaletteItem,
    tokenizeQuery: tokenizeQuery,
  };
});
