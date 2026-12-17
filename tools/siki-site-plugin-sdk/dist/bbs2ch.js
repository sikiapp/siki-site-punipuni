"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.boardInfoOf = boardInfoOf;
exports.datBytes = datBytes;
exports.decodeEntities = decodeEntities;
exports.formatCursor = void 0;
exports.header = header;
exports.kakoPath = void 0;
exports.parseCursor = parseCursor;
exports.parseDat = parseDat;
exports.parseSetting = parseSetting;
exports.parseSubject = parseSubject;
exports.plainText = plainText;
exports.postForm = postForm;
exports.postHeaders = void 0;
exports.readAnswer = readAnswer;
exports.readDat = readDat;
exports.sendPost = sendPost;
// Parts for 2ch-compatible sites: SETTING.TXT, subject.txt, the dat with range updates
// kept in ThreadPage.cursor, and bbs.cgi writing as Siki's built-in 2ch handling did.
// Plugins import it from 'siki-site-plugin-sdk/bbs2ch', which bundles this file alone.
// See docs/Site_Plugin_2ch_Compatible_Plan.md in the Siki repository.

function codePoint(n) {
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : undefined;
}

/** Turns numeric and the common named character references into characters. */
function decodeEntities(s) {
  return s.replace(/&#(\d+);/g, (all, n) => codePoint(Number(n)) ?? all).replace(/&#x([0-9a-f]+);/gi, (all, n) => codePoint(parseInt(n, 16)) ?? all).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

/** Plain text of an HTML fragment, on one line. */
function plainText(html) {
  return decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

/** A header of a fetch result, by case-insensitive name. */
function header(res, name) {
  const key = Object.keys(res.headers || {}).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : String(res.headers[key]);
}

/** SETTING.TXT as key/value pairs, references decoded. */
function parseSetting(text) {
  const setting = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_]+)=(.*)$/);
    if (m) setting[m[1]] = decodeEntities(m[2]).trim();
  }
  return setting;
}

/** BoardInfo from SETTING.TXT: BBS_TITLE, BBS_NONAME_NAME and BBS_THREAD_STOP. */
function boardInfoOf(setting) {
  const limit = Number(setting.BBS_THREAD_STOP);
  return {
    ...(setting.BBS_TITLE ? {
      title: setting.BBS_TITLE
    } : {}),
    ...(setting.BBS_NONAME_NAME ? {
      noname: setting.BBS_NONAME_NAME
    } : {}),
    ...(Number.isInteger(limit) && limit > 0 ? {
      threadLimit: limit
    } : {})
  };
}

/** subject.txt: <key>.dat<>title (count). Titles become plain text; createdAt is the key's time. */
function parseSubject(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(\d{9,10})\.dat<>(.*?)\s*\((\d+)\)\s*$/);
    if (!m) continue;
    const title = plainText(m[2]);
    if (!title) continue;
    rows.push({
      threadkey: m[1],
      title,
      resCount: Number(m[3]),
      createdAt: Number(m[1]) * 1000
    });
  }
  return rows;
}

/** A parsed dat; a site's own parse may also give the author it takes off the title. */

/**
 * The posts of dat text (name<>mail<>date ID<>body<>title) whose first line is post
 * `from`. The date column goes whole into dateText, so Siki reads the date and ID from it
 * as it reads any 2ch dat. `fixLine` rewrites each raw line first. The title (post 1's
 * last column) is plain text.
 */
function parseDat(text, from = 1, fixLine) {
  const lines = text.replace(/\r/g, '').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const posts = [];
  let title;
  lines.forEach((raw, i) => {
    const line = fixLine ? fixLine(raw) : raw;
    const [name = '', mail = '', dateid = '', body = '', subject] = line.split('<>');
    const num = from + i;
    if (num === 1 && subject) title = plainText(subject) || undefined;
    posts.push({
      num,
      name,
      mail,
      dateText: dateid,
      body
    });
  });
  return {
    posts,
    ...(title ? {
      title
    } : {})
  };
}

/** What readDat keeps in ThreadPage.cursor: the dat's byte length and the posts it held. */

const formatCursor = c => `${c.bytes}:${c.posts}`;
exports.formatCursor = formatCursor;
function parseCursor(cursor) {
  const m = cursor?.match(/^(\d{1,12}):(\d{1,7})$/);
  return m ? {
    bytes: Number(m[1]),
    posts: Number(m[2])
  } : undefined;
}

/** The whole dat's byte length: Content-Range's total, or the length of an uncompressed 200. */
function datBytes(res) {
  const total = header(res, 'content-range')?.match(/\/(\d+)\s*$/)?.[1];
  if (total) return Number(total);
  const encoding = header(res, 'content-encoding');
  const length = header(res, 'content-length');
  if (res.status === 200 && length && /^\d+$/.test(length) && (!encoding || encoding === 'identity')) return Number(length);
  return undefined;
}
/**
 * Reads a thread's dat for getThread, as Siki's built-in dat_partial_mode did. With a
 * cursor that matches the stored posts, it reads from the byte before the stored length:
 * that byte must be the newline that ended the last stored post, or the dat was rewritten
 * (a post removed, say) and is read whole. The whole dat is read with bytes=0-, which
 * 2ch-compatible servers answer uncompressed with the length in Content-Range. A dat
 * reached through a redirect to a /kako/ path, or found at kakoUrl, is archived.
 * Throws unchanged when nothing is new, gone or notFound when the dat is missing.
 */
async function readDat(opts, ctx, src) {
  const cursor = parseCursor(opts.cursor);
  if (!opts.retry && cursor && cursor.bytes > 0 && cursor.posts > 0 && cursor.posts === opts.knownCount) {
    const rest = await readRest(cursor, ctx, src);
    if (rest) return rest;
    ctx.log.info(`${src.url}: the dat changed before byte ${cursor.bytes}; reading it whole`);
  }
  return readWhole(opts, ctx, src);
}
const fetchDat = (ctx, url, src, range) => ctx.fetch(url, {
  encoding: src.encoding ?? 'cp932',
  headers: {
    ...src.headers,
    ...(range ? {
      range
    } : {})
  }
});
const parseOf = src => src.parse ?? ((text, from) => parseDat(text, from));
const isKako = res => /\/kako\//.test(res.url ?? '');

/** The cursor for a read that ends at the dat's end; cleared when that is unknown or a post is cut. */
function cursorAfter(res, text, posts) {
  const bytes = datBytes(res);
  return bytes !== undefined && text.endsWith('\n') ? formatCursor({
    bytes,
    posts
  }) : '';
}
async function readRest(cursor, ctx, src) {
  const res = await fetchDat(ctx, src.url, src, `bytes=${cursor.bytes - 1}-`);
  // Some servers answer 304 to a range at or past the end.
  if (res.status === 304) throw ctx.errors.unchanged();
  if (res.status !== 206 || !res.text.startsWith('\n')) return undefined;
  const rest = res.text.slice(1);
  if (!rest) throw ctx.errors.unchanged();
  const {
    posts
  } = parseOf(src)(rest, cursor.posts + 1);
  return {
    posts,
    ...(isKako(res) ? {
      archived: true
    } : {}),
    cursor: cursorAfter(res, rest, cursor.posts + posts.length)
  };
}
async function readWhole(opts, ctx, src) {
  const res = await fetchDat(ctx, src.url, src, 'bytes=0-');
  if (res.status === 200 || res.status === 206) {
    const page = parseOf(src)(res.text, 1);
    if (!page.posts.length) throw ctx.errors.notFound();
    return {
      ...page,
      ...(isKako(res) ? {
        archived: true
      } : {}),
      cursor: cursorAfter(res, res.text, page.posts.length)
    };
  }
  if (res.status !== 404) throw new Error(`HTTP ${res.status}`);
  if (src.kakoUrl) {
    const kako = await fetchDat(ctx, src.kakoUrl, src);
    if (kako.status === 200 && kako.text) {
      const page = parseOf(src)(kako.text, 1);
      if (page.posts.length) return {
        ...page,
        archived: true,
        cursor: ''
      };
    }
  }
  throw opts.knownCount > 0 ? ctx.errors.gone() : ctx.errors.notFound();
}

/** The past-log path Siki's built-in 2ch reading tried: <board>/kako/<4 digits>/<5 digits>/<key>.dat. */
const kakoPath = (board, key) => `${board}/kako/${key.slice(0, 4)}/${key.slice(0, 5)}/${key}.dat`;

/** Characters Siki's built-in 2ch writing sent as &#12316; (make_escaped_query). */
exports.kakoPath = kakoPath;
const waveDash = s => s.replace(/[〜～]/g, '&#12316;');

/**
 * The fields bbs.cgi receives, in the order Siki's built-in 2ch writing sent them. A
 * target without threadkey creates a thread.
 */
function postForm(draft, target, now = Date.now()) {
  const form = {
    submit: target.threadkey ? '書き込む' : '新規スレッド作成',
    // As the built-in: a time 50 to 80 seconds back.
    time: String(Math.floor(now / 1000 - (50 + Math.random() * 30))),
    bbs: target.board
  };
  if (target.threadkey) form.key = target.threadkey;
  form.FROM = waveDash(draft.name);
  form.mail = waveDash(draft.mail);
  form.MESSAGE = waveDash(draft.message);
  if (target.subject !== undefined) form.subject = waveDash(target.subject);
  return form;
}

/** The headers Siki's built-in 2ch writing sent with a post. */
const postHeaders = referer => ({
  referer,
  'content-type': 'application/x-www-form-urlencoded',
  accept: '*/*',
  'upgrade-insecure-requests': '1'
});
exports.postHeaders = postHeaders;
/** True when `url` is https on one of `domains` or under one. */
function onDomains(url, domains) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && domains.some(d => u.hostname === d || u.hostname.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

/**
 * bbs.cgi's answer, read as Siki's built-in 2ch writing read it: "書きこみました" is
 * posted (with X-ResNum as the post's number), "書き込み確認" asks to confirm (keeping
 * the hidden fields of a <!-- 2ch_X:cookie --> page), an answer that is only an https URL
 * on `domains` is finished in the browser, "認証" or "同意" asks to confirm, anything
 * else is an error.
 */
function readAnswer(res, domains) {
  const body = res.text ?? '';
  if (/<title>[^<]*書き(?:こ|込)み(?:ました。?|終了|完了)[^<]*<\/title>/i.test(body) || /<body>書きこみが終わりました。/i.test(body)) {
    const num = Number(header(res, 'x-resnum'));
    return Number.isInteger(num) && num >= 1 ? {
      status: 'posted',
      num
    } : {
      status: 'posted'
    };
  }
  const bodyText = plainText(body.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? '');
  if (/<title>[^<]*書き込み確認[^<]*<\/title>/i.test(body)) {
    const confirmFields = {};
    if (/<!-- 2ch_X:cookie -->/.test(body)) {
      for (const m of body.matchAll(/<input type=hidden name=['"]?(\w+)['"]? value=['"]?(\w+)['"]?.*?>/g)) confirmFields[m[1]] = m[2];
    }
    return {
      status: 'confirm',
      message: bodyText || '書き込み確認',
      confirmFields
    };
  }
  const error = body.match(/<title>(ERROR[^<>]+)/i)?.[1] ?? body.match(/<font[^>]*><b[^>]*>(?:ＥＲＲＯＲ：|ERROR:)\s?([\s\S]+?)<\/b>/i)?.[1] ?? body.match(/<!--\s*2ch_X:error(.*?) -->([^<]*)/i)?.slice(1).find(s => s && s.trim());
  if (/^https?:\/\/\S+$/.test(body.trim())) {
    const url = body.trim();
    return onDomains(url, domains) ? {
      status: 'browser',
      url
    } : {
      status: 'error',
      message: url
    };
  }
  if (bodyText && /認証|同意/.test(bodyText)) return {
    status: 'confirm',
    message: bodyText
  };
  const message = bodyText || (error ? plainText(error) : '') || plainText(body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '') || (body.length < 100 ? plainText(body) : '');
  return {
    status: 'error',
    message: message || `書き込めませんでした（HTTP ${res.status}）`
  };
}
/**
 * Posts a form to bbs.cgi. The hidden fields of a confirmation page are kept in ctx.store
 * (confirm:<host>) and sent with the confirmed post; a post that goes through clears them.
 */
async function sendPost(ctx, p) {
  const host = new URL(p.url).hostname;
  const key = `confirm:${host}`;
  const form = {
    ...p.form
  };
  if (p.confirmed) {
    const extra = await ctx.store.get(key);
    if (extra) Object.assign(form, extra);
  }
  const res = await ctx.send(p.url, {
    method: 'POST',
    headers: postHeaders(p.referer),
    body: form,
    encoding: p.encoding ?? 'cp932'
  });
  const {
    confirmFields,
    ...result
  } = (p.read ?? (r => readAnswer(r, p.domains ?? [host])))(res);
  if (result.status === 'confirm' && confirmFields && Object.keys(confirmFields).length) await ctx.store.set(key, confirmFields);else if (result.status === 'posted') await ctx.store.delete(key);
  if (result.status === 'error') ctx.log.info(`bbs.cgi answered HTTP ${res.status}: ${result.message}`);
  return result;
}