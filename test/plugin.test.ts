import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'

import { createTestContext, readManifest, runArchive, runCreateThread, runReply, runResolveUrl, runThread, runThreadList } from '@romtenma/siki-site-plugin-sdk/testing'
import type { FetchInit } from '@romtenma/siki-site-plugin-sdk'
import plugin, {
  ARCHIVE_PAGE_SIZE, ARCHIVE_TTL, archiveUrl, clearArchiveCache, datUrl, firstBody, HOST, parseLastUpdates, splitLevel, threadNoname, writeUrl,
} from '../src/index'

// SETTING.TXT, subject.txt, current.php, the dat and the warehouse here are written in the
// form bbs.punipuni.eu served them (December 2026) rather than copied, so the tests hold
// no one's posts. ctx.fetch gives text already decoded from Shift_JIS, so byte counts are
// made up but consistent.

const { manifest, errors } = readManifest(join(__dirname, '..'))
const domains = manifest?.domains ?? []
const KEY = '1797500000'
const board = { type: 'board', host: HOST, board: 'vaporeon' } as const
const thread = { type: 'thread', host: HOST, board: 'vaporeon', threadkey: KEY } as const
const BASE = `https://${HOST}/vaporeon/`
const THREAD_URL = `https://${HOST}/test/read.cgi/vaporeon/${KEY}/`
const DAT = datUrl('vaporeon', KEY)

const NAME = '名無しの旅人@転載禁止'
const DAT_TEXT = [
  `${NAME}</b>【レベル:470】<b></b>【総カキコ数:21186】<b> </b> (岐阜 2lJk-QVD2)<b><><>2026/12/17(木) 20:28:50.81 ID:IIbGDXis<> !774:${NAME}!level合計:<b>678</b> <br> !pucchoy <br> テンプレ �<br> <hr>★スレ主表示をOFFにしましたぶい！<hr>★ねずみさんを出禁にしたぶい！<>総合スレPart1`,
  `</b>【ぷにん法帖Lv.1148 ≪あと22時間32分以内に51回ｶｷｺでLvUP≫】<b></b>【残高:9,301&#8369; 国債:1.3e+22&#8369;】<b><>sage<>2026/12/17(木) 20:29:00.00 ID:AbCdEfGh<> &gt;&gt;1 <>`,
].join('\n') + '\n'

const range = (init: FetchInit) => init.headers?.range

test('the manifest is valid and declares the domain, HTTP/1.1, slips, replies and threads', () => {
  assert.deepEqual(errors, [])
  assert.equal(manifest?.id, 'punipuni')
  assert.deepEqual(manifest?.domains, ['punipuni.eu'])
  assert.equal(manifest?.http2, false)
  assert.deepEqual(manifest?.thread, { slip: true })
  assert.deepEqual(manifest?.post, { reply: true, createThread: true })
})

test('URLs resolve with the built-in interpreter\'s host, board and key', async () => {
  const ctx = createTestContext()
  const resolve = async (url: string) => (await runResolveUrl(plugin, url, ctx, domains))
  assert.deepEqual((await resolve(BASE)).ref, board)
  assert.deepEqual((await resolve(`http://${HOST}/vaporeon`)).ref, board)
  for (const page of ['subback.html', 'current.php', 'kakolog.php', 'index.html']) assert.deepEqual((await resolve(`${BASE}${page}`)).ref, board, page)
  assert.deepEqual((await resolve(THREAD_URL)).ref, thread)
  assert.deepEqual((await resolve(`${THREAD_URL}5-10`)).ref, { ...thread, res: 5 })
  assert.deepEqual((await resolve(`${THREAD_URL}l50`)).ref, thread)
  assert.deepEqual((await resolve(DAT)).ref, thread)
  for (const url of [`https://${HOST}/`, `https://${HOST}/test/`, `https://${HOST}/kako/`, `https://${HOST}/auth/`,
    `https://${HOST}/test/read.cgi/vaporeon/12345/`, 'https://punipuni.eu/vaporeon/', 'https://wiki.punipuni.eu/', 'https://example.org/vaporeon/']) {
    assert.equal((await resolve(url)).ref, null, url)
  }
  assert.equal(plugin.buildUrl({ ...thread, res: 3 }), `${THREAD_URL}3`)
  assert.equal(plugin.buildUrl(board), BASE)
})

test('the board reads SETTING.TXT and subject.txt in Shift_JIS, with each thread\'s last post time from current.php', async () => {
  const ctx = createTestContext({
    routes: {
      [`${BASE}SETTING.TXT`]: 'BBS_TITLE=ぷにぷに板\nBBS_NONAME_NAME=ぷにぷに名無しさん\n',
      [`${BASE}subject.txt`]: `${KEY}.dat<>総合スレPart1 (466)\n1797478127.dat<>ワイ社畜、吐く&#129326; (169)\nbroken\n`,
      [`${BASE}current.php`]: [
        '<script>',
        '\tvar jsonData = [',
        '\t{',
        `\t\tid: "${KEY}",`,
        '\t\tnum: "1",',
        '\t\tdate: "2026-12-17 20:28:50",',
        '\t\tlastupdate: "2026-12-17 21:04:50",',
        '\t\ttitle: "総合スレPart1 (466)",',
        '\t},',
        '\t{',
        '\t\tid: "1797478127",',
        '\t\tlastupdate: "",',
        '\t\ttitle: "ワイ社畜、吐く",',
        '\t},',
        '\t];',
        '</script>',
      ].join('\n'),
    },
  })
  assert.deepEqual(await plugin.getBoardInfo!(board, ctx), { title: 'ぷにぷに板', noname: 'ぷにぷに名無しさん' })
  const { rows } = await runThreadList(plugin, board, ctx)
  assert.deepEqual(rows, [
    { threadkey: KEY, title: '総合スレPart1', resCount: 466, createdAt: Number(KEY) * 1000, updatedAt: Date.parse('2026-12-17T21:04:50+09:00') },
    { threadkey: '1797478127', title: 'ワイ社畜、吐く🤮', resCount: 169, createdAt: 1797478127000 },
  ])
  const byUrl = new Map(ctx.requests.map(r => [r.url, r.init]))
  assert.equal(byUrl.get(`${BASE}subject.txt`)?.encoding, 'cp932')
  assert.equal(byUrl.get(`${BASE}current.php`)?.encoding, undefined, 'current.php is UTF-8')
  for (const r of ctx.requests) assert.equal(r.init.headers, undefined, 'no user agent of its own, as the built-in')
})

test('a list without current.php (a redirect page, an error) still opens from subject.txt', async () => {
  const subject = `${KEY}.dat<>総合スレPart1 (466)\n`
  const redirected = createTestContext({ routes: { [`${BASE}subject.txt`]: subject, [`${BASE}current.php`]: '<script>window.location.href=\'subback.html\';</script>' } })
  assert.deepEqual((await runThreadList(plugin, board, redirected)).rows, [{ threadkey: KEY, title: '総合スレPart1', resCount: 466, createdAt: Number(KEY) * 1000 }])
  const failed = createTestContext({ routes: { [`${BASE}subject.txt`]: subject, [`${BASE}current.php`]: () => { throw new Error('reset') } } })
  assert.equal((await runThreadList(plugin, board, failed)).rows.length, 1)
  await assert.rejects(plugin.getThreadList(board, createTestContext()), (e: any) => e.code === 'not_found')
  assert.deepEqual(await plugin.getBoardInfo!(board, createTestContext()), {}, 'a board without SETTING.TXT still opens')
  assert.equal(parseLastUpdates('var jsonData = [\n{ id: "1797500000", lastupdate: "2026/12/17" }\n];').size, 0, 'an unknown time format is skipped')
})

test('a thread is read whole: levels come off the names, post 1 gives the thread\'s noname, and it updates from its byte length', async () => {
  const REST = `${NAME}</b>【経験値:12/50】<b> </b>&#9773;<b><><>2026/12/17(木) 20:30:00.00 ID:QrStUvWx<> 3 <>\n`
  const ctx = createTestContext({
    routes: { [DAT]: (_url, init) => {
      const r = range(init as FetchInit)
      if (r === 'bytes=0-') return { status: 206, text: DAT_TEXT, headers: { 'content-range': 'bytes 0-599/600' } }
      if (r === 'bytes=599-') return { status: 206, text: `\n${REST}`, headers: { 'content-range': 'bytes 599-699/700' } }
      return { status: 416 }
    } },
  })
  const { page, text, warnings } = await runThread(plugin, thread, ctx)
  assert.deepEqual(warnings, [])
  assert.equal(page.title, '総合スレPart1')
  assert.equal(page.noname, NAME)
  assert.equal(page.cursor, '600:2')
  const [one, two] = page.posts
  assert.equal(one.name, `${NAME}</b>【総カキコ数:21186】<b> </b> (岐阜 2lJk-QVD2)<b>`, 'other marks stay for Siki\'s 2ch name handling')
  assert.deepEqual(one.level, { label: '【レベル:470】', value: 470 })
  assert.equal(one.body, ` !774:${NAME}!level合計:<b>678</b> <br> !pucchoy <br> テンプレ <br> <hr>★スレ主表示をOFFにしましたぶい！<br>★ねずみさんを出禁にしたぶい！`,
    'U+FFFD is dropped; the first <hr> stays and later ones become line breaks')
  assert.equal(two.name, '')
  assert.deepEqual(two.level, { label: '【ぷにん法帖Lv.1148 ≪あと22時間32分以内に51回ｶｷｺでLvUP≫】 【残高:9,301₱ 国債:1.3e+22₱】', value: 1148 })
  assert.match(text.split('\n')[1], /<>【ぷにん法帖Lv\.1148 .*】<>1148$/, 'the level goes in the lname and lvl columns')

  const { page: next } = await runThread(plugin, thread, ctx, { knownCount: 2, cursor: page.cursor })
  assert.deepEqual(next.posts.map(p => p.num), [3])
  assert.equal(next.posts[0].name, `${NAME}</b>【経験値:12/50】<b> </b>&#9773;<b>`)
  assert.equal(next.posts[0].level, undefined)
  assert.equal(next.cursor, '700:3')
  assert.equal(next.noname, undefined, 'a read without post 1 keeps the stored noname')
  assert.equal(next.title, undefined)

  const missing = createTestContext({ routes: { [DAT]: { status: 404 } } })
  await assert.rejects(plugin.getThread(thread, { knownCount: 2, retry: false }, missing), (e: any) => e.code === 'gone')
})

test('levels, noname and post 1\'s body in detail', () => {
  assert.deepEqual(splitLevel('名前 </b>&#9773;<b> </b> (ﾌﾟｯﾁｮｲ c83K-Ahcf)<b>'), { name: '名前 </b>&#9773;<b> </b> (ﾌﾟｯﾁｮｲ c83K-Ahcf)<b>' })
  assert.deepEqual(splitLevel('転載禁止@</b>【ぷにん法帖Lv.12 ≪あと1時間2分でLvUP(ｶｷｺ回数達成！)≫】<b> </b>&#9773;<b>'),
    { name: '転載禁止@ </b>&#9773;<b>', level: { label: '【ぷにん法帖Lv.12 ≪あと1時間2分でLvUP(ｶｷｺ回数達成！)≫】', value: 12 } },
    'without a balance after it, only the level comes off')
  assert.deepEqual(splitLevel('名前</b>【総カキコ数:5】<b></b>【残高:1&#8369;】<b>'), { name: '名前</b>【総カキコ数:5】<b></b>【残高:1&#8369;】<b>' },
    'a balance stays unless it follows a level')
  assert.equal(threadNoname('本文<br> !774:スレの名無し <br>続き'), 'スレの名無し')
  assert.equal(threadNoname('!774:<b>名無し</b>!kaisentlv:50'), '名無し')
  assert.equal(threadNoname('本文 !774:名無し'), '', 'only at the start of a line')
  assert.equal(firstBody('本文 <hr>通知'), '本文 <hr>通知', 'one <hr> stays as it is')
  assert.equal(firstBody('本文'), '本文', 'no <hr> is added')
})

test('the past-log warehouse: vaporeon\'s kakovaporeon/subject.txt, newest first in pages of 2000, kept for 12 hours', async () => {
  clearArchiveCache()
  const keys = Array.from({ length: ARCHIVE_PAGE_SIZE + 3 }, (_, i) => String(1538826765 + i * 3600))
  let served = 0
  const ctx = createTestContext({
    routes: { [archiveUrl()]: () => {
      served++
      return [...keys].reverse().map((k, i) => `${k}.dat<>スレ${i} &amp; その${i} (1001)`).concat('', '1539772370.dat<> (3)').join('\n')
    } },
  })
  const { page, ranges, threads, warnings } = await runArchive(plugin, board, ctx)
  assert.deepEqual(warnings, [])
  assert.equal(page, 0)
  assert.deepEqual(ranges, [{ page: 0, label: '2018/10/06 〜 2018/12/29' }, { page: 1, label: '2018/10/06 〜 2018/10/06' }])
  assert.equal(threads.length, ARCHIVE_PAGE_SIZE)
  assert.deepEqual(threads[0], { threadkey: keys.at(-1), title: 'スレ0 & その0', resCount: 1001 })
  const last = await runArchive(plugin, board, ctx, 1)
  assert.equal(last.page, 1)
  assert.deepEqual(last.threads.map(t => t.threadkey), keys.slice(0, 3).reverse())
  assert.equal(served, 1, 'the list is read once and kept')
  assert.equal(ctx.requests[0].init.encoding, 'cp932')

  assert.deepEqual((await runArchive(plugin, { ...board, board: 'leafeon' }, ctx)).value, { page: 0, ranges: [], threads: [] }, 'other boards have no warehouse')
  assert.ok(ARCHIVE_TTL === 12 * 60 * 60 * 1000)
  clearArchiveCache()
  const empty = await runArchive(plugin, board, createTestContext())
  assert.deepEqual([empty.ranges, empty.threads], [[{ page: 0, label: '範囲 01' }], []])
  clearArchiveCache()
})

test('a reply goes in Shift_JIS with the fields and headers of Siki\'s built-in 2ch writing, without X-ResNum', async () => {
  const done = { text: '<html><head><title>書きこみました。</title></head><body>書きこみが終わりました。</body></html>', headers: { 'x-resnum': '13' } }
  const ctx = createTestContext({ routes: { [`POST ${writeUrl()}`]: done }, domains })
  const { result } = await runReply(plugin, thread, ctx, { name: '名無し', mail: 'sage', message: '〜テスト～' }, domains)
  assert.deepEqual(result, { status: 'posted' }, 'as the built-in, the post\'s number is not taken from X-ResNum')
  const [{ url, init }] = ctx.sends
  assert.equal(url, `https://${HOST}/test/bbs.cgi`)
  assert.equal(init.encoding, 'cp932')
  assert.deepEqual(init.headers, { referer: THREAD_URL, 'content-type': 'application/x-www-form-urlencoded', accept: '*/*', 'upgrade-insecure-requests': '1' })
  const form = init.body as Record<string, string>
  assert.deepEqual(Object.keys(form), ['submit', 'time', 'bbs', 'key', 'FROM', 'mail', 'MESSAGE'])
  assert.deepEqual([form.submit, form.bbs, form.key, form.FROM, form.MESSAGE], ['書き込む', 'vaporeon', KEY, '名無し', '&#12316;テスト&#12316;'])

  const created = createTestContext({ routes: { [`POST ${writeUrl()}`]: done }, domains })
  assert.equal((await runCreateThread(plugin, board, created, { subject: '新スレ', message: '本文' }, domains)).result.status, 'posted')
  const t = created.sends[0].init
  assert.equal((t.headers as Record<string, string>).referer, BASE)
  assert.deepEqual(t.body, { submit: '新規スレッド作成', time: (t.body as any).time, bbs: 'vaporeon', FROM: '', mail: '', MESSAGE: '本文', subject: '新スレ' })
})

test('a confirmation page\'s hidden fields go with the confirmed post; errors show as the site wrote them', async () => {
  let answer = '<html><head><title>■ 書き込み確認 ■</title></head><!-- 2ch_X:cookie --><body>書き込み確認します。<input type=hidden name="yuki" value="akari"></body></html>'
  const ctx = createTestContext({ routes: { [`POST ${writeUrl()}`]: () => ({ text: answer }) }, domains })
  assert.deepEqual((await runReply(plugin, thread, ctx, { message: 'a' }, domains)).result, { status: 'confirm', message: '書き込み確認します。' })
  assert.deepEqual(ctx.storeData()[`confirm:${HOST}`], { yuki: 'akari' })
  answer = '<title>書きこみました。</title>'
  assert.equal((await runReply(plugin, thread, ctx, { message: 'a', confirmed: true }, domains)).result.status, 'posted')
  assert.equal((ctx.sends[1].init.body as Record<string, string>).yuki, 'akari')
  assert.equal(ctx.storeData()[`confirm:${HOST}`], undefined)

  answer = `https://${HOST}/test/auth.cgi`
  assert.deepEqual((await runReply(plugin, thread, ctx, { message: 'a' }, domains)).result, { status: 'browser', url: `https://${HOST}/test/auth.cgi` })
  answer = '<html><head><title>ＥＲＲＯＲ！</title></head><body><b>ＥＲＲＯＲ：レベルが足りません！</b></body></html>'
  assert.deepEqual((await runReply(plugin, thread, ctx, { message: 'a' }, domains)).result, { status: 'error', message: 'ＥＲＲＯＲ：レベルが足りません！' })
})
