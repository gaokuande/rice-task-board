import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { config, cookiePrefix } from './config.mjs'
import { HttpError } from './rice.mjs'
import * as store from './store.mjs'

const attempts = new Map()
const timer = setInterval(() => {
  for (const [id, attempt] of attempts) if (attempt.expires <= Date.now()) attempts.delete(id)
}, 60_000)
timer.unref()

const random = () => randomBytes(32).toString('base64url')
const escape = (value) => String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])

const mockUsers = [
  { id: 'demo-user-a', handle: '稻香小满', name: '小满' },
  { id: 'demo-user-b', handle: '田野阿青', name: '阿青' },
  { id: 'demo-user-c', handle: '周城阿鹏', name: '阿鹏' },
]

export function cookie(name, value, seconds) {
  const secure = config.publicOrigin.startsWith('https:') ? '; Secure' : ''
  return `${cookiePrefix}${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure}`
}

export function readCookie(req, name) {
  const full = `${cookiePrefix}${name}=`
  return (req.headers.cookie || '').split('; ').find((part) => part.startsWith(full))?.slice(full.length)
}

function sign(payload) {
  return createHmac('sha256', config.sessionSecret).update(payload).digest('base64url')
}

function decode(value) {
  if (!value) return null
  const parts = value.split('.')
  if (parts.length !== 2) return null
  const expected = sign(parts[0])
  if (expected.length !== parts[1].length) return null
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(parts[1]))) return null
  try {
    const session = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
    return session.expires > Date.now() ? session : null
  } catch {
    return null
  }
}

export function sessionFrom(req) {
  return decode(readCookie(req, 'sid'))
}

export function requireSession(req) {
  const session = sessionFrom(req)
  if (!session) throw new HttpError(401, '请先登录')
  return session
}

export function sessionProvider(session) {
  return session?.provider || (session?.demo ? 'mock' : 'xjdao')
}

export function faucetUserId(session) {
  const provider = sessionProvider(session)
  if (provider === 'mock') return session.sub
  if (provider === 'xjdao') return session.riceUserId || session.sub
  throw new HttpError(403, '领取积分需要乡建Dao 账号登录')
}

function makeSession(user) {
  const provider = user.provider || (config.demoMode ? 'mock' : 'xjdao')
  const payload = Buffer.from(JSON.stringify({
    sub: user.id,
    provider,
    riceUserId: user.riceUserId || (provider === 'xjdao' ? user.id : ''),
    handle: user.handle,
    name: user.name || user.handle,
    demo: Boolean(user.demo ?? config.demoMode),
    writer: user.writer || '',
    writeUntil: user.writeUntil || 0,
    issuer: user.issuer || (provider === 'xjdao' ? config.xjdao.api : ''),
    expires: Date.now() + config.sessionTtl,
  })).toString('base64url')
  return `${payload}.${sign(payload)}`
}

function redirect(res, location, cookies = []) {
  res.writeHead(303, { location, 'set-cookie': cookies, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
  res.end()
}

function page(res, status, body) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  })
  res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>登录 · 稻米任务公告栏</title><style>body{font-family:system-ui,sans-serif;background:#f7f6f0;color:#26372c;margin:0;padding:40px}main{max-width:520px;margin:auto;background:#fff;padding:32px;border:1px solid #e2e4d8;border-radius:16px}h1{font-size:22px;margin:0 0 8px}.warn{background:#fff5dd;border:1px solid #e9c87a;padding:12px;border-radius:8px;font-size:14px}button,.provider{display:block;width:100%;box-sizing:border-box;padding:12px;margin-top:12px;border:1px solid #b9c7ae;background:#eef4e8;border-radius:10px;cursor:pointer;font-size:15px;text-align:center;color:#26372c;text-decoration:none}a{color:#2d6a4f}</style><main>${body}</main></html>`)
}

function beginAttempt(req, res, provider, target, cookies = []) {
  const browser = random()
  const state = random()
  const verifier = random()
  attempts.set(browser, { provider, state, verifier, expires: Date.now() + 600_000 })
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  target.search = new URLSearchParams({
    ...Object.fromEntries(target.searchParams),
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  }).toString()
  return redirect(res, target.href, [...cookies, cookie('oauth-attempt', browser, 600)])
}

function consumeAttempt(req, res, provider, url) {
  const browser = readCookie(req, 'oauth-attempt')
  const attempt = attempts.get(browser)
  const params = url.searchParams
  const invalid = !attempt || attempt.provider !== provider || attempt.expires <= Date.now()
    || params.getAll('state').length !== 1 || params.get('state') !== attempt.state
  if (!invalid) attempts.delete(browser)
  if (invalid) {
    page(res, 400, '<h1>登录请求已失效</h1><p><a href="/auth/start">重新登录</a></p>')
    return null
  }
  if (params.has('error') || params.getAll('code').length !== 1 || !params.get('code')) {
    page(res, 400, '<h1>授权未完成</h1><p><a href="/">返回公告栏</a></p>')
    return null
  }
  return { attempt, code: params.get('code') }
}

async function exchange(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  })
  if (!response.ok) throw new Error('token exchange failed')
  const token = await response.json()
  if (token.token_type !== 'Bearer' || typeof token.access_token !== 'string' || !token.access_token) {
    throw new Error('invalid token')
  }
  return token
}

async function userinfo(url, accessToken) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) throw new Error('userinfo failed')
  return response.json()
}

function stableSub(value) {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (Number.isSafeInteger(value)) return String(value)
  return ''
}

export function choose(req, res) {
  if (config.demoMode) return redirect(res, '/mock/login')
  const options = []
  if (config.xjdao.enabled) options.push('<a class="provider" href="/auth/xjdao/start">使用乡建Dao 账号登录</a>')
  if (config.semi.enabled) options.push('<a class="provider" href="/auth/semi/start">使用 Semi 账号登录</a>')
  if (!options.length) return page(res, 503, '<h1>登录暂未开放</h1><p>请配置 OAuth 客户端。</p>')
  return page(res, 200, `<h1>选择登录方式</h1><p>不同账号对应的任务、订单和分享记录彼此独立。</p>${options.join('')}<p><a href="/">返回公告栏</a></p>`)
}

export function startXjdao(req, res) {
  if (!config.xjdao.enabled) throw new HttpError(404, '乡建Dao 登录未配置')
  const target = new URL('/oauth/authorize', config.xjdao.frontend)
  target.search = new URLSearchParams({
    client_id: config.xjdao.clientId,
    redirect_uri: config.xjdao.redirectUri,
    response_type: 'code',
    scope: config.xjdao.scope,
  })
  return beginAttempt(req, res, 'xjdao', target)
}

export async function callbackXjdao(req, res, url) {
  if (!config.xjdao.enabled) throw new HttpError(404, '乡建Dao 登录未配置')
  const valid = consumeAttempt(req, res, 'xjdao', url)
  if (!valid) return
  try {
    const token = await exchange(new URL('/api/oauth/token', config.xjdao.api), {
      grant_type: 'authorization_code',
      client_id: config.xjdao.clientId,
      client_secret: config.xjdao.clientSecret,
      code: valid.code,
      code_verifier: valid.attempt.verifier,
      redirect_uri: config.xjdao.redirectUri,
    })
    const info = await userinfo(new URL('/api/oauth/userinfo', config.xjdao.api), token.access_token)
    const sub = stableSub(info.sub)
    if (!sub) throw new Error('missing sub')
    const scopes = String(token.scope || '').split(/\s+/)
    const canWrite = scopes.includes('posts:write')
    const value = makeSession({
      id: sub,
      provider: 'xjdao',
      riceUserId: sub,
      handle: info.handle || `乡建用户 ${sub.slice(0, 6)}`,
      writer: canWrite ? token.access_token : '',
      writeUntil: canWrite ? Date.now() + Math.max(60, Number(token.expires_in) || 900) * 1000 : 0,
    })
    return redirect(res, '/', [cookie('oauth-attempt', '', 0), cookie('sid', value, Math.floor(config.sessionTtl / 1000))])
  } catch {
    return page(res, 502, '<h1>登录失败</h1><p>请重新发起授权。</p><p><a href="/auth/start">重新登录</a></p>')
  }
}

export function startSemi(req, res) {
  if (!config.semi.enabled) throw new HttpError(404, 'Semi 登录未配置')
  const target = new URL('/oauth/authorize', config.semi.frontend)
  target.search = new URLSearchParams({
    client_id: config.semi.clientId,
    redirect_uri: config.semi.redirectUri,
    response_type: 'code',
    scope: config.semi.scope,
  })
  return beginAttempt(req, res, 'semi', target)
}

export async function callbackSemi(req, res, url) {
  if (!config.semi.enabled) throw new HttpError(404, 'Semi 登录未配置')
  const valid = consumeAttempt(req, res, 'semi', url)
  if (!valid) return
  try {
    const token = await exchange(new URL('/oauth/token', config.semi.issuer), {
      grant_type: 'authorization_code',
      client_id: config.semi.clientId,
      client_secret: config.semi.clientSecret,
      code: valid.code,
      code_verifier: valid.attempt.verifier,
      redirect_uri: config.semi.redirectUri,
    })
    const info = await userinfo(new URL('/oauth/userinfo', config.semi.issuer), token.access_token)
    const sub = stableSub(info.sub)
    if (!sub) throw new Error('missing sub')
    const value = makeSession({
      id: `semi:${sub}`,
      provider: 'semi',
      riceUserId: '',
      handle: info.handle || `Semi 用户 ${sub.slice(0, 6)}`,
      issuer: config.semi.issuer,
    })
    return redirect(res, '/', [cookie('oauth-attempt', '', 0), cookie('sid', value, Math.floor(config.sessionTtl / 1000))])
  } catch {
    return page(res, 502, '<h1>登录失败</h1><p>请重新发起授权。</p><p><a href="/auth/start">重新登录</a></p>')
  }
}

export function mockLogin(req) {
  if (!config.demoMode) throw new HttpError(404, '真实环境不支持演示登录')
  const desired = String(new URLSearchParams(req.body || '').get('user') || '')
  const user = mockUsers.find((item) => item.id === desired)
  if (!user) throw new HttpError(400, '请选择测试账号')
  return cookie('sid', makeSession({ ...user, provider: 'mock', demo: true }), Math.floor(config.sessionTtl / 1000))
}

export function logout(res) {
  return redirect(res, '/', [cookie('sid', '', 0)])
}

function normalizeArticle(article) {
  if (!article || !article.url) return null
  let input = String(article.url).trim()
  if (!input) return null
  if (Buffer.byteLength(input) > 2048) throw new HttpError(422, '文章链接过长')
  let url
  try { url = new URL(input) } catch { throw new HttpError(422, '文章链接格式不正确') }
  if (url.protocol !== 'https:' || url.username || url.password) throw new HttpError(422, '文章链接必须使用 HTTPS 且不能包含账号信息')
  input = url.href
  const result = { url: input }
  for (const field of ['title', 'description']) {
    if (article[field] == null) continue
    const text = String(article[field]).trim()
    if (Buffer.byteLength(text) > 2048) throw new HttpError(422, `文章${field === 'title' ? '标题' : '简介'}过长`)
    if (text) result[field] = text
  }
  return result
}

export async function publish(session, text, key, articleInput) {
  const content = String(text || '').trim()
  if (!content) throw new HttpError(422, '分享内容不能为空')
  if (Array.from(new Intl.Segmenter().segment(content)).length > 300 || Buffer.byteLength(content) > 3000) {
    throw new HttpError(422, '分享内容最多 300 字')
  }
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(key)) throw new HttpError(422, '发布幂等键格式不正确')
  const article = normalizeArticle(articleInput)
  if (!article && articleInput && String(articleInput.url || '').trim()) {
    throw new HttpError(422, '文章链接格式不正确')
  }

  if (config.demoMode || sessionProvider(session) === 'mock') {
    const post = {
      id: key,
      userId: session.sub,
      text: content,
      article,
      postUrl: `${config.publicOrigin}/#square`,
      at: Date.now(),
    }
    store.addPost(post)
    return post
  }
  if (sessionProvider(session) !== 'xjdao') throw new HttpError(403, '需要使用乡建Dao 账号授权后才能发帖')
  if (!session.writer || session.writeUntil <= Date.now()) throw new HttpError(403, '发帖授权已过期，请重新登录授权')

  const response = await fetch(new URL('/v1/posts', config.xjdao.api), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    headers: {
      authorization: `Bearer ${session.writer}`,
      'content-type': 'application/json',
      'idempotency-key': key,
    },
    body: JSON.stringify({ text: content, ...(article ? { article } : {}) }),
  })
  if (response.status === 401 || response.status === 403) throw new HttpError(403, '没有发帖权限，请重新授权 posts:write')
  if (response.status === 409) throw new HttpError(409, '同一发布操作的内容与上次不同，请重新填写')
  if (response.status === 400 || response.status === 422) throw new HttpError(422, '发布内容不符合社区要求')
  if (!response.ok) throw new HttpError(502, '发布到社区广场失败')
  const result = await response.json()
  if (typeof result.post_url !== 'string') throw new HttpError(502, '帖子地址无效')
  const link = new URL(result.post_url)
  if (link.protocol !== 'https:' || link.origin !== config.xjdao.frontend) throw new HttpError(502, '帖子地址无效')
  const post = {
    id: key,
    userId: session.sub,
    text: content,
    article,
    postUrl: link.href,
    uri: result.uri,
    cid: result.cid,
    at: Date.now(),
  }
  store.addPost(post)
  return post
}
