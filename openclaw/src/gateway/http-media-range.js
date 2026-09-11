// Pure helpers for HTTP Accept media-range parsing.
const HTTP_TOKEN_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const HTTP_QVALUE_PATTERN = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/u;
const HTTP_OPTIONAL_WHITESPACE_PATTERN = /^[\t ]+|[\t ]+$/gu;
function trimHttpOptionalWhitespace(value) {
    return value.replace(HTTP_OPTIONAL_WHITESPACE_PATTERN, "");
}
function splitOutsideQuotedStrings(value, delimiter) {
    const parts = [];
    let start = 0;
    let quoted = false;
    let escaped = false;
    for (let index = 0; index < value.length; index += 1) {
        const character = value[index];
        if (quoted) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (character === "\\") {
                escaped = true;
                continue;
            }
            if (character === '"') {
                quoted = false;
            }
            continue;
        }
        if (character === '"') {
            quoted = true;
            continue;
        }
        if (character === delimiter) {
            parts.push(value.slice(start, index));
            start = index + 1;
        }
    }
    if (quoted || escaped) {
        return null;
    }
    parts.push(value.slice(start));
    return parts;
}
function parseParameterValue(value) {
    if (HTTP_TOKEN_PATTERN.test(value)) {
        return value;
    }
    if (value.length < 2 || value[0] !== '"' || value.at(-1) !== '"') {
        return null;
    }
    let parsed = "";
    let escaped = false;
    for (let index = 1; index < value.length - 1; index += 1) {
        const character = value[index];
        if (escaped) {
            parsed += character;
            escaped = false;
            continue;
        }
        if (character === "\\") {
            escaped = true;
            continue;
        }
        if (character === '"') {
            return null;
        }
        parsed += character;
    }
    return escaped ? null : parsed;
}
function normalizeParameterValue(name, value) {
    return name === "charset" ? value.toLowerCase() : value;
}
function parseMediaType(value, allowQuality) {
    const segments = splitOutsideQuotedStrings(value, ";");
    if (!segments) {
        return null;
    }
    const mediaType = trimHttpOptionalWhitespace(segments.shift() ?? "").toLowerCase();
    const [type, subtype, ...extra] = mediaType.split("/");
    if (extra.length > 0 ||
        !type ||
        !subtype ||
        !HTTP_TOKEN_PATTERN.test(type) ||
        !HTTP_TOKEN_PATTERN.test(subtype)) {
        return null;
    }
    let quality = 1;
    let qualitySeen = false;
    const parameters = new Map();
    for (const rawParameter of segments) {
        const parameter = trimHttpOptionalWhitespace(rawParameter);
        // RFC 9110 permits a semicolon whose optional parameter is omitted.
        if (!parameter) {
            continue;
        }
        const separator = parameter.indexOf("=");
        const name = (separator < 0 ? parameter : parameter.slice(0, separator)).toLowerCase();
        if (!HTTP_TOKEN_PATTERN.test(name)) {
            return null;
        }
        if (separator <= 0) {
            return null;
        }
        // Parameter grammar has no whitespace around `=`; accepting it can route
        // a malformed negotiation request into a persistent SSE response.
        const rawValue = parameter.slice(separator + 1);
        if (!rawValue) {
            return null;
        }
        if (name === "q") {
            // RFC 9110 recognizes q as the weight regardless of parameter order;
            // every other parameter still participates in representation matching.
            if (!allowQuality || qualitySeen || !HTTP_QVALUE_PATTERN.test(rawValue)) {
                return null;
            }
            qualitySeen = true;
            quality = Number(rawValue);
            continue;
        }
        const parameterValue = parseParameterValue(rawValue);
        if (parameterValue === null || parameters.has(name)) {
            return null;
        }
        parameters.set(name, normalizeParameterValue(name, parameterValue));
    }
    return { type, subtype, parameters, quality };
}
function matchesRepresentation(range, representation) {
    if (range.type !== representation.type || range.subtype !== representation.subtype) {
        return false;
    }
    for (const [name, value] of range.parameters) {
        if (representation.parameters.get(name) !== value) {
            return false;
        }
    }
    return true;
}
/**
 * Checks for an explicit, positive-quality media range in an Accept field.
 * Wildcards intentionally do not opt callers into long-lived streaming responses.
 */
export function hasExplicitAcceptableMediaRange(accept, expectedRepresentation) {
    if (!accept) {
        return false;
    }
    const representation = parseMediaType(expectedRepresentation, false);
    if (!representation) {
        return false;
    }
    const ranges = splitOutsideQuotedStrings(accept, ",");
    if (!ranges) {
        return false;
    }
    let bestSpecificity = -1;
    let bestExplicitQuality = 0;
    for (const range of ranges) {
        if (!trimHttpOptionalWhitespace(range)) {
            continue;
        }
        const parsedRange = parseMediaType(range, true);
        if (!parsedRange || !matchesRepresentation(parsedRange, representation)) {
            continue;
        }
        const specificity = parsedRange.parameters.size;
        if (specificity > bestSpecificity) {
            bestSpecificity = specificity;
            bestExplicitQuality = parsedRange.quality;
        }
        else if (specificity === bestSpecificity) {
            bestExplicitQuality = Math.max(bestExplicitQuality, parsedRange.quality);
        }
    }
    return bestSpecificity >= 0 && bestExplicitQuality > 0;
}
