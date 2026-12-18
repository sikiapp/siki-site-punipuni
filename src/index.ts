// Siki site plugin for しゃわまんぷにぷに！ (bbs.punipuni.eu), 2ch-compatible boards.
//
//   https://bbs.punipuni.eu/<board>/                           → board
//   https://bbs.punipuni.eu/test/read.cgi/<board>/<key>/[<n>]  → thread [post n]
//   https://bbs.punipuni.eu/<board>/dat/<key>.dat              → thread
//
// References use the same host, board and key as the built-in interpreter, so its logs
// (site punipuni.eu) continue.
//
// Reading: SETTING.TXT, subject.txt and the dat in Shift_JIS, with the parts in
// @romtenma/siki-site-plugin-sdk/bbs2ch; current.php adds each thread's last post time to the list.
// The site's levels (【レベル:N】, 【ぷにん法帖Lv.N …】) come off the name as Post.level;
// post 1's `!774:<name>` is the thread's own noname. The past-log warehouse is
// /kakovaporeon/subject.txt, for the vaporeon board only.
// Writing: /test/bbs.cgi with the fields Siki's built-in 2ch writing sent. The site does
// not serve HTTP/2 to Siki's client, so the manifest turns it off (siki.http2: false).
// See docs/Site_Plugin_2ch_Compatible_Plan.md §12 in the Siki repository.

import type {
  ArchivePage, ArchiveRange, BoardInfo, BoardRef, FetchResult, Post, PostContext, PostDraft, PostResult, SiteContext,
  SitePlugin, SiteRef, ThreadDraft, ThreadFetchOptions, ThreadPage, ThreadRef, ThreadRow,
} from '@romtenma/siki-site-plugin-sdk'
import {
  boardInfoOf, parseDat, parseSetting, parseSubject, plainText, postForm, readAnswer, readDat, sendPost,
  type PostAnswer,
} from '@romtenma/siki-site-plugin-sdk/bbs2ch'

export const HOST = 'bbs.punipuni.eu'
const ENCODING = 'cp932'

const BOARD_RE = /^[A-Za-z0-9_]{1,64}$/
/** Path names that are not boards (the built-in's ignore_board). */
const NOT_BOARDS = new Set(['test', 'auth', 'kako'])
const KEY_RE = /^\d{9,10}$/

const boardOk = (board: string) => BOARD_RE.test(board) && !NOT_BOARDS.has(board.toLowerCase())
const refOk = (ref: SiteRef) => ref.host === HOST && boardOk(ref.board) && (ref.type === 'board' || KEY_RE.test(ref.threadkey))

export const boardUrl = (board: string) => `https://${HOST}/${board}/`
export const threadUrl = (board: string, key: string, res?: number) => `https://${HOST}/test/read.cgi/${board}/${key}/${res ? res : ''}`
export const datUrl = (board: string, key: string) => `https://${HOST}/${board}/dat/${key}.dat`
export const writeUrl = () => `https://${HOST}/test/bbs.cgi`

const fetchText = (ctx: SiteContext, url: string) => ctx.fetch(url, { encoding: ENCODING })

/** A JST date and time as current.php writes it ("2026-12-17 21:04:50"), in milliseconds. */
function jstTime(text: string): number | undefined {
  const m = text.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/)
  const ms = m ? Date.parse(`${m[1]}T${m[2]}+09:00`) : NaN
  return Number.isFinite(ms) ? ms : undefined
}

/**
 * The last post time of each thread in current.php, by thread key. The page holds them in
 * a script's array (`var jsonData = [{ id: "…", lastupdate: "…", … }, …];`), read here
 * as text: the page's script is never run.
 */
export function parseLastUpdates(html: string): Map<string, number> {
  const times = new Map<string, number>()
  const array = html.match(/\b(?:var|let|const)\s+jsonData\s*=\s*\[([\s\S]*?)\n\s*\]\s*;/)?.[1]
  if (!array) return times
  for (const entry of array.split(/\}\s*,?/)) {
    const id = entry.match(/\bid\s*:\s*["'](\d{9,10})["']/)?.[1]
    const last = entry.match(/\blastupdate\s*:\s*["']([^"']*)["']/)?.[1]
    const time = last ? jstTime(last) : undefined
    if (id && time !== undefined) times.set(id, time)
  }
  return times
}

/**
 * The name's level, taken off as Post.level: 【レベル:N】, or 【ぷにん法帖Lv.N ≪…≫】 with the
 * 【残高:…】 that follows it. Each sits in its own `</b>…<b>`; other marks stay for Siki's
 * 2ch name handling.
 */
export function splitLevel(name: string): { name: string, level?: Post['level'] } {
  const segments = [...name.matchAll(/<\/b>(【[^<>]*?】)<b>/g)]
  const at = segments.findIndex(s => /^【(?:レベル:\d+|ぷにん法帖Lv\.\d+[\s】])/.test(s[1]))
  if (at < 0) return { name }
  const taken = [segments[at]]
  const hoten = segments[at][1].startsWith('【ぷにん法帖')
  const next = segments[at + 1]
  // The balance directly follows the level: …≫】<b></b>【残高:…】<b>
  if (hoten && next && next.index === segments[at].index! + segments[at][0].length && next[1].startsWith('【残高:')) taken.push(next)
  const value = Number(segments[at][1].match(/(?:レベル:|Lv\.)(\d+)/)![1])
  const label = taken.map(s => plainText(s[1])).join(' ')
  let rest = name
  for (const s of [...taken].reverse()) rest = rest.slice(0, s.index) + rest.slice(s.index! + s[0].length)
  return { name: rest, level: { label, value } }
}

/** Post 1's `!774:<name>` line: the thread's own noname, up to the next command (`!…`). */
export function threadNoname(body: string): string {
  const line = body.match(/(?:^|<br>)\s*!774:\s*(.*?)\s*(?:<br>|$)/)?.[1] ?? ''
  return plainText(line.replace(/!.*$/, ''))
}

/**
 * Post 1's body: the site lists its notices after the text, each after an <hr>. As the
 * built-in showed them, the first <hr> stays and the later ones become line breaks.
 */
export function firstBody(body: string): string {
  const parts = body.split('<hr>')
  return parts.length > 2 ? `${parts[0]}<hr>${parts.slice(1).join('<br>')}` : body
}

/** The posts of dat text whose first line is post `from`, as the built-in read them. */
export function parseThread(text: string, from = 1): { posts: Post[], title?: string, noname?: string } {
  // Bytes that are not Shift_JIS decode to U+FFFD; the built-in dropped them.
  const { posts, title } = parseDat(text, from, line => line.replace(/�/g, ''))
  let noname: string | undefined
  for (const post of posts) {
    const { name, level } = splitLevel(post.name)
    post.name = name
    if (level) post.level = level
    if (post.num === 1) {
      noname = threadNoname(post.body)
      post.body = firstBody(post.body)
    }
  }
  return { posts, ...(title ? { title } : {}), ...(noname !== undefined ? { noname } : {}) }
}

/** The board with a past-log warehouse, and the warehouse's subject.txt. */
export const ARCHIVE_BOARD = 'vaporeon'
export const archiveUrl = () => `https://${HOST}/kako${ARCHIVE_BOARD}/subject.txt`
/** Threads on one page of the warehouse, as the built-in split it. */
export const ARCHIVE_PAGE_SIZE = 2000
/** How long the warehouse's list (some 90000 threads, 6MB) is kept before reading it again. */
export const ARCHIVE_TTL = 12 * 60 * 60 * 1000

/** The warehouse's threads, newest first. */
export function parseArchive(text: string): ThreadRow[] {
  return parseSubject(text)
    .map(({ threadkey, title, resCount }) => ({ threadkey, title, resCount }))
    .sort((a, b) => Number(b.threadkey) - Number(a.threadkey))
}

/** A thread key's date in JST, as yyyy/MM/dd. */
function jstDate(key: string): string {
  const d = new Date(Number(key) * 1000 + 9 * 60 * 60 * 1000)
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`
}

/** One page of the warehouse; each range is labelled with the dates of its oldest and newest thread. */
export function archivePage(threads: ThreadRow[], page: number): ArchivePage {
  const count = Math.max(1, Math.ceil(threads.length / ARCHIVE_PAGE_SIZE))
  const ranges: ArchiveRange[] = []
  for (let i = 0; i < count; i++) {
    const chunk = threads.slice(i * ARCHIVE_PAGE_SIZE, (i + 1) * ARCHIVE_PAGE_SIZE)
    const label = chunk.length
      ? `${jstDate(chunk[chunk.length - 1].threadkey)} 〜 ${jstDate(chunk[0].threadkey)}`
      : `範囲 ${String(i + 1).padStart(2, '0')}`
    ranges.push({ page: i, label })
  }
  const p = Math.min(Math.max(page, 0), count - 1)
  return { page: p, ranges, threads: threads.slice(p * ARCHIVE_PAGE_SIZE, (p + 1) * ARCHIVE_PAGE_SIZE) }
}

type ArchiveCache = { at: number, threads: ThreadRow[] }
let archiveCache: ArchiveCache | undefined
let archiveLoading: Promise<ThreadRow[]> | undefined

/** For tests: forgets the warehouse's list. */
export function clearArchiveCache() {
  archiveCache = undefined
  archiveLoading = undefined
}

/**
 * The warehouse's threads, kept in memory for ARCHIVE_TTL as the built-in kept the file.
 * When it cannot be read again, the list read before is used.
 */
async function archiveThreads(ctx: SiteContext, now = Date.now()): Promise<ThreadRow[]> {
  if (archiveCache && now - archiveCache.at < ARCHIVE_TTL) return archiveCache.threads
  archiveLoading ??= (async () => {
    try {
      const res = await fetchText(ctx, archiveUrl())
      if (res.status === 200) {
        const threads = parseArchive(res.text)
        if (threads.length) {
          archiveCache = { at: Date.now(), threads }
          return threads
        }
      }
      ctx.log.info(`${archiveUrl()} answered HTTP ${res.status}`)
      return archiveCache?.threads ?? []
    } finally {
      archiveLoading = undefined
    }
  })()
  return archiveLoading
}

/** bbs.cgi's answer without the post's number: as the built-in, X-ResNum is not used to mark the user's post. */
export function readPunipuniAnswer(res: FetchResult): PostAnswer {
  const answer = readAnswer(res, [HOST])
  return answer.status === 'posted' ? { status: 'posted' } : answer
}

const plugin: SitePlugin = {
  resolveUrl(url: URL): SiteRef | null {
    if (url.hostname.toLowerCase() !== HOST || !/^https?:$/.test(url.protocol)) return null
    const path = url.pathname
    const read = path.match(/^\/test\/read\.cgi\/([^/]+)\/(\d{9,10})(?:\/(.*))?$/)
    if (read) {
      const [, board, threadkey, rest] = read
      if (!boardOk(board)) return null
      // …/5, …/5-10, …/5n name post 5; l50 and -100 name no single post.
      const n = Number(rest?.match(/^(\d+)(?:[-n,]|$)/)?.[1] ?? 0)
      return { type: 'thread', host: HOST, board, threadkey, ...(n >= 1 ? { res: n } : {}) }
    }
    const dat = path.match(/^\/([^/]+)\/dat\/(\d{9,10})\.dat$/)
    if (dat) return boardOk(dat[1]) ? { type: 'thread', host: HOST, board: dat[1], threadkey: dat[2] } : null
    const board = path.match(/^\/([^/]+)\/?(?:index\.html?|subback\.html|current\.php|kakolog\.php)?$/)
    if (board && boardOk(board[1])) return { type: 'board', host: HOST, board: board[1] }
    return null
  },

  buildUrl(ref: SiteRef): string {
    return ref.type === 'board' ? boardUrl(ref.board) : threadUrl(ref.board, ref.threadkey, ref.res)
  },

  async getBoardInfo(ref: BoardRef, ctx: SiteContext): Promise<BoardInfo> {
    if (!refOk(ref)) throw ctx.errors.notFound()
    const res = await fetchText(ctx, `${boardUrl(ref.board)}SETTING.TXT`)
    return res.status === 200 ? boardInfoOf(parseSetting(res.text)) : {}
  },

  async getThreadList(ref: BoardRef, ctx: SiteContext): Promise<ThreadRow[]> {
    if (!refOk(ref)) throw ctx.errors.notFound()
    const base = boardUrl(ref.board)
    const [res, current] = await Promise.all([
      fetchText(ctx, `${base}subject.txt`),
      ctx.fetch(`${base}current.php`).catch((e: unknown) => {
        ctx.log.info(`${base}current.php could not be read: ${e instanceof Error ? e.message : e}`)
        return undefined
      }),
    ])
    if (res.status === 404) throw ctx.errors.notFound()
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`)
    // current.php gives each thread's last post time; without it the list still opens.
    const times = current?.status === 200 ? parseLastUpdates(current.text) : new Map<string, number>()
    return parseSubject(res.text).map(row => {
      const updatedAt = times.get(row.threadkey)
      return updatedAt !== undefined ? { ...row, updatedAt } : row
    })
  },

  async getThread(ref: ThreadRef, opts: ThreadFetchOptions, ctx: SiteContext): Promise<ThreadPage> {
    if (!refOk(ref)) throw ctx.errors.notFound()
    return readDat(opts, ctx, { url: datUrl(ref.board, ref.threadkey), encoding: ENCODING, parse: parseThread })
  },

  async getArchive(ref: BoardRef, page: number, ctx: SiteContext): Promise<ArchivePage> {
    if (!refOk(ref)) throw ctx.errors.notFound()
    if (ref.board !== ARCHIVE_BOARD) return { page: 0, ranges: [], threads: [] }
    return archivePage(await archiveThreads(ctx), page)
  },

  post: {
    async reply(ref: ThreadRef, draft: PostDraft, ctx: PostContext): Promise<PostResult> {
      if (!refOk(ref)) return { status: 'error', message: 'スレッドの URL が正しくありません' }
      return sendPost(ctx, {
        url: writeUrl(),
        referer: threadUrl(ref.board, ref.threadkey),
        form: postForm(draft, { board: ref.board, threadkey: ref.threadkey }),
        confirmed: draft.confirmed,
        read: readPunipuniAnswer,
      })
    },

    async createThread(ref: BoardRef, draft: ThreadDraft, ctx: PostContext): Promise<PostResult> {
      if (!refOk(ref)) return { status: 'error', message: '板の URL が正しくありません' }
      return sendPost(ctx, {
        url: writeUrl(),
        referer: boardUrl(ref.board),
        form: postForm(draft, { board: ref.board, subject: draft.subject }),
        confirmed: draft.confirmed,
        read: readPunipuniAnswer,
      })
    },
  },
}

export default plugin
