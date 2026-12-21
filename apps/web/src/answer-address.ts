import type { Code, Construct, Effects, Extension, State, TokenizeContext } from "micromark-util-types";

/**
 * An address in the text of an answer: `http://` or `https://`, then each character up to white space, `<`, `*`, a `)`
 * that closes no `(` of the address, or a Chinese or full-width punctuation mark of `ENDS`. ASCII punctuation at its
 * end is text, as in GFM. The address is
 * one token, so the parser reads the text after it as Markdown, and an emphasis mark in it stays in it. An address that
 * starts with `www.` is text. The tokens are those of a CommonMark autolink, so the tree has a link with the address as
 * its text.
 */
export function webAddressSyntax(): Extension {
  return { text: { [codeOf("h")]: address } };
}

const codeOf = (mark: string) => mark.charCodeAt(0);
const codes = (marks: string) => new Set([...marks].map(codeOf));
// The set has no `·` and no dash, because the name of a page can have them.
const ENDS = codes("，。、；：？！（）［］【】《》〈〉「」『』〔〕“”‘’…");
// The ASCII punctuation that is text at the end of an address (GFM).
const TRAIL = codes("!\"',.:;?]_~");
const PREFIX = "http";

// A negative code is a line ending, a tab, or a virtual space. A `*` is an emphasis mark, and a `)` that closes no
// `(` of the address is the end of a bracket around it.
const ends = (code: Code, opened: number) => code === null || code < 0 || code === codeOf("<") || ENDS.has(code)
  || code === codeOf("*") || code === codeOf(")") && opened === 0 || /\s/u.test(String.fromCharCode(code));
const asciiAlphanumeric = (code: Code) => code !== null && /[A-Za-z0-9]/.test(String.fromCharCode(code));

const address: Construct = { name: "webAddress", tokenize: tokenizeAddress };

function tokenizeAddress(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  let prefix = 0;
  let slashes = 0;
  let opened = 0;
  // An address does not start inside a word.
  if (asciiAlphanumeric(this.previous)) return nok;
  effects.enter("autolink");
  effects.enter("autolinkProtocol");
  return scheme;

  function scheme(code: Code): State | undefined {
    if (prefix < PREFIX.length) {
      if (code !== codeOf(PREFIX[prefix]!)) return nok(code);
      prefix++;
      effects.consume(code);
      return scheme;
    }
    if (code !== codeOf("s")) return colon(code);
    effects.consume(code);
    return colon;
  }

  function colon(code: Code): State | undefined {
    if (code !== codeOf(":")) return nok(code);
    effects.consume(code);
    return slash;
  }

  function slash(code: Code): State | undefined {
    if (slashes === 2) return asciiAlphanumeric(code) ? path(code) : nok(code);
    if (code !== codeOf("/")) return nok(code);
    slashes++;
    effects.consume(code);
    return slash;
  }

  function path(code: Code): State | undefined {
    if (ends(code, opened)) return done(code);
    if (code === codeOf("(")) opened++;
    if (code === codeOf(")")) opened--;
    if (TRAIL.has(code!)) return effects.check({ partial: true, tokenize: trailOf(opened) }, done, inside)(code);
    return inside(code);
  }

  function inside(code: Code): State | undefined {
    effects.consume(code);
    return path;
  }

  function done(code: Code): State | undefined {
    effects.exit("autolinkProtocol");
    effects.exit("autolink");
    return ok(code);
  }
}

/**
 * The construct that succeeds when only ASCII punctuation of `TRAIL` comes before the end of an address with `opened`
 * open brackets. A `]` before `(` or `[` is the end of the label of a link.
 */
function trailOf(opened: number) {
  return function tokenizeTrail(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
    return more;

    function more(code: Code): State | undefined {
      if (ends(code, opened)) return ok(code);
      if (!TRAIL.has(code!)) return nok(code);
      effects.consume(code);
      return code === codeOf("]") ? afterBracket : more;
    }

    function afterBracket(code: Code): State | undefined {
      return code === codeOf("(") || code === codeOf("[") ? ok(code) : more(code);
    }
  };
}
