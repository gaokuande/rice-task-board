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
  if (!session) throw new HttpError(401, '请先使用乡建Dao 账号登录')
  return session
}

function makeSession(user) {
  const payload = Buffer.from(JSON.stringify({
    sub: user.id,
    handle: user.handle,
    name: user.name || user.handle,
    demo: config.demoMode,
    writer: config.demoMode ? 'mock' : user.writer,
    writeUntil: user.writeUntil || 0,
    issuer: config.demoMode ? 'mock' : config.xjdao.api,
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
  res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>登录 · 稻米任务公告栏</title><style>body{font-family:system-ui,sans-serif;background:#f7f6f0;color:#26372c;margin:0;padding:40px}main{max-width:520px;margin:auto;background:#fff;padding:32px;border:1px solid #e2e4d8;border-radius:16px}h1{font-size:22px;margin:0 0 8px}.warn{background:#fff5dd;border:1px solid #e9c87a;padding:12px;border-radius:8px;font-size:14px}button{display:block;width:100%;padding:12px;margin-top:12px;border:1px solid #b9c7ae;background:#eef4e8;border-radius:10px;cursor:pointer;font-size:15px}a{color:#2d6a4f}</style><main>${body}</main></html>`)
}

export function start(req, res, url) {
  if (config.demoMode) {
    const options = mockUsers.map((user) => `<button type="submit" name="user" value="${escape(user.id)}">以 ${escape(user.handle)} 进入</button>`).join('')
    return page(res, 200, `<h1>模拟登录</h1><p class="warn">当前为本地演示模式，尚未配置乡建Dao OAuth 客户端。请选择测试账号。</p><form method="post" action="/mock/login">${options}</form><p><a href="/">返回公告栏</a></p>`)
  }
  const browser = random()
  const state = random()
  const verifier = random()
  attempts.set(browser, { state, verifier, expires: Date.now() + 600_000 })
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const target = new URL('/oauth/authorize', config.xjdao.frontend)
  target.search = new URLSearchParams({
    client_id: config.xjdao.clientId,
    redirect_uri: config.xjdao.redirectUri,
    response_type: 'code',
    scope: config.xjdao.scope,
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  })
  return redirect(res, target.href, [cookie('oauth-attempt', browser, 600)])
}

export async function callback(req, res, url) {
  if (config.demoMode) return page(res, 404, '<h1>演示模式无需回调</h1><p><a href="/">返回公告栏</a></p>')
  const params = url.searchParams
  const browser = readCookie(req, 'oauth-attempt')
  const attempt = attempts.get(browser)
  if (!attempt || attempt.expires <= Date.now() || params.getAll('state').length !== 1 || params.get('state') !== attempt.state) {
    return page(res, 400, '<h1>登录请求已失效</h1><p><a href="/auth/xjdao/start">重新登录</a></p>')
  }
  attempts.delete(browser)
  if (params.has('error') || params.getAll('code').length !== 1 || !params.get('code')) {
    return page(res, 400, '<h1>授权未完成</h1><p><a href="/">返回公告栏</a></p>')
  }
  try {
    const options = { redirect: 'error', signal: AbortSignal.timeout(10000) }
    const tokenResponse = await fetch(new URL('/api/oauth/token', config.xjdao.api), {
      ...options,
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: config.xjdao.clientId,
        client_secret: config.xjdao.clientSecret,
        code: params.get('code'),
        code_verifier: attempt.verifier,
        redirect_uri: config.xjdao.redirectUri,
      }),
    })
    if (!tokenResponse.ok) throw new Error('token exchange failed')
    const token = await tokenResponse.json()
    if (token.token_type !== 'Bearer' || typeof token.access_token !== 'string') throw new Error('invalid token')
    const infoResponse = await fetch(new URL('/api/oauth/userinfo', config.xjdao.api), {
      ...options,
      headers: { authorization: `Bearer ${token.access_token}` },
    })
    if (!infoResponse.ok) throw new Error('userinfo failed')
    const info = await infoResponse.json()
    const sub = typeof info.sub === 'string' ? info.sub.trim() : Number.isSafeInteger(info.sub) ? String(info.sub) : ''
    if (!sub) throw new Error('missing sub')
    const scopes = String(token.scope || '').split(/\s+/)
    const canWrite = scopes.includes('posts:write')
    const value = makeSession({
      id: sub,
      handle: info.handle || `乡建用户 ${sub.slice(0, 6)}`,
      writer: canWrite ? token.access_token : undefined,
      writeUntil: canWrite ? Date.now() + Math.max(60, Number(token.expires_in) || 900) * 1000 : 0,
    })
    return redirect(res, '/', [cookie('oauth-attempt', '', 0), cookie('sid', value, Math.floor(config.sessionTtl / 1000))])
  } catch {
    return page(res, 502, '<h1>登录失败</h1><p>请重新发起授权。</p><p><a href="/auth/xjdao/start">重新登录</a></p>')
  }
}

export function mockLogin(req) {
  if (!config.demoMode) throw new HttpError(404, '真实环境不支持模拟登录')
  const desired = String(new URLSearchParams(req.body || '').get('user') || '')
  const user = mockUsers.find((item) => item.id === desired)
  if (!user) throw new HttpError(400, '请选择测试账号')
  return cookie('sid', makeSession(user), Math.floor(config.sessionTtl / 1000))
}

export function logout(res) {
  return redirect(res, '/', [cookie('sid', '', 0)])
}

export async function publish(session, text, key) {
  const content = String(text || '').trim()
  if (!content) throw new HttpError(422, '分享内容不能为空')
  if (Array.from(new Intl.Segmenter().segment(content)).length > 300 || Buffer.byteLength(content) > 3000) {
    throw new HttpError(422, '分享内容最多 300 字')
  }
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(key)) throw new HttpError(422, '发布幂等键格式不正确')
  if (config.demoMode) {
    const post = { id: key, userId: session.sub, text: content, postUrl: `${config.publicOrigin}/#square`, at: Date.now() }
    store.addPost(post)
    return post
  }
  if (!session.writer || session.writeUntil <= Date.now()) throw new HttpError(403, '发帖授权已过期，请重新登录授权')
  const response = await fetch(new URL('/v1/posts', config.xjdao.api), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: {
      authorization: `Bearer ${session.writer}`,
      'content-type': 'application/json',
      'idempotency-key': key,
    },
    body: JSON.stringify({ text: content }),
  })
  if (response.status === 401 || response.status === 403) throw new HttpError(403, '没有发帖权限，请重新授权 posts:write')
  if (!response.ok) throw new HttpError(502, '发布到社区广场失败')
  const result = await response.json()
  const link = new URL(result.post_url)
  if (link.protocol !== 'https:' || link.origin !== config.xjdao.frontend) throw new HttpError(502, '帖子地址无效')
  const post = { id: key, userId: session.sub, text: content, postUrl: link.href, uri: result.uri, cid: result.cid, at: Date.now() }
  store.addPost(post)
  return post
}
