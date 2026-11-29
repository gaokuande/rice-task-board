import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config, allowedOrigins } from './lib/config.mjs'
import { HttpError } from './lib/rice.mjs'
import * as rice from './lib/rice.mjs'
import * as oauth from './lib/oauth.mjs'
import * as store from './lib/store.mjs'
import { tasks, products, taskById, productBySku, displayPrice } from './lib/tasks.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const publicDir = join(root, 'public')
const escape = (value) => String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])

async function readBody(req) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 16_000) throw new HttpError(413, '请求内容过长')
  }
  req.body = body
  return body
}

function json(res, status, data) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  })
  res.end(JSON.stringify(data))
}

function html(res, status, body) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  })
  res.end(body)
}

function shell(title, content, tone = 'ok') {
  const color = tone === 'ok' ? '#2d6a4f' : tone === 'warn' ? '#9a6700' : '#a32d2d'
  const bg = tone === 'ok' ? '#edf6ee' : tone === 'warn' ? '#fff5dd' : '#fcecec'
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · 稻米任务公告栏</title><style>body{font-family:system-ui,-apple-system,"PingFang SC",sans-serif;background:#f7f6f0;color:#26372c;margin:0;padding:40px}main{max-width:560px;margin:40px auto;background:#fff;border:1px solid #e2e4d8;border-radius:18px;padding:36px}.badge{display:inline-block;background:${bg};color:${color};padding:6px 12px;border-radius:999px;font-size:13px}h1{font-size:24px;margin:18px 0 10px}p{line-height:1.8;color:#4d5b51}code{background:#f2f4ed;padding:3px 7px;border-radius:6px;font-size:12px}a{display:inline-block;margin-top:20px;background:${color};color:#fff;text-decoration:none;padding:11px 18px;border-radius:10px}</style><main><span class="badge">${tone === 'ok' ? '完成' : tone === 'warn' ? '处理中' : '提示'}</span><h1>${escape(title)}</h1>${content}<a href="/">返回公告栏</a></main></html>`
}

function checkOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return
  if (allowedOrigins.has(origin)) return
  const host = req.headers.host
  if (!host) throw new HttpError(403, '请求来源无效')
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
    || (config.publicOrigin.startsWith('https:') ? 'https' : 'http')
  if (origin === `${proto}://${host}`) return
  throw new HttpError(403, '请求来源无效')
}

function sessionUser(session) {
  if (!session) return null
  return {
    id: session.sub,
    handle: session.handle,
    name: session.name || session.handle,
    provider: oauth.sessionProvider(session),
    demo: session.demo,
    canShare: session.writeUntil > Date.now(),
  }
}

function myOrders(userId) {
  return store.allOrders()
    .filter((order) => order.userId === userId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 20)
    .map((order) => ({
      id: order.riceId,
      sku: order.sku,
      name: productBySku(order.sku)?.name || order.sku,
      amount: order.amount,
      status: order.status,
      fulfilledAt: order.fulfilledAt,
      transactionTail: order.transactionId?.slice(-8) || null,
    }))
}

function bootstrap(req) {
  const session = oauth.sessionFrom(req)
  const user = sessionUser(session)
  return {
    config: {
      appName: config.appName,
      demoMode: config.demoMode,
      pointLabel: config.rice.label,
      faucetUrl: config.faucet.claimUrl,
      faucetConfigured: config.faucet.enabled,
      authProviders: {
        xjdao: config.xjdao.enabled,
        semi: config.semi.enabled,
      },
      publicOrigin: config.publicOrigin,
    },
    tasks: tasks.map((task) => ({
      ...task,
      claim: user ? store.getClaim(user.id, task.id) : null,
    })),
    products: products.map((product) => ({ ...product, displayPrice: displayPrice(product, config.rice.divisor) })),
    me: user
      ? {
          user,
          balance: config.demoMode ? rice.demoBalance(user.id) : null,
          claims: store.myClaims(user.id),
          orders: myOrders(user.id),
          posts: store.myPosts(user.id).map((post) => ({ id: post.id, text: post.text, article: post.article || null, postUrl: post.postUrl, at: post.at })),
        }
      : { user: null, balance: null, claims: {}, orders: [], posts: [] },
  }
}

async function settle(riceId, session) {
  const local = store.orderByRice(riceId)
  if (!local) throw new HttpError(404, '支付订单不存在')
  if (session && local.userId !== session.sub) throw new HttpError(403, '这不是当前账号的订单')
  const payment = await rice.getPayment(riceId)
  if (payment.status && payment.status !== local.status && !local.fulfilledAt) {
    local.status = payment.status
    store.saveOrder(local)
  }
  if (rice.verifyPayment(payment, local)) rice.fulfill(riceId, payment.transaction_id)
  return store.orderByRice(riceId)
}

function serveStatic(res, pathname) {
  const file = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  if (file.includes('..') || file.includes('\\')) throw new HttpError(404, '页面不存在')
  const type = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' }[extname(file)] || 'application/octet-stream'
  const data = readFileSync(join(publicDir, file))
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
  res.end(data)
}

async function handle(req, res) {
  const url = new URL(req.url, config.publicOrigin)
  const path = url.pathname
  const method = req.method

  if (method === 'GET' && path === '/healthz') return json(res, 200, { ok: true, demoMode: config.demoMode })

  if (method === 'GET' && (path === '/' || path === '/app.js' || path === '/styles.css')) return serveStatic(res, path)

  if (method === 'GET' && path === '/api/bootstrap') return json(res, 200, bootstrap(req))

  if (method === 'GET' && path === '/auth/start') return oauth.choose(req, res)
  if (method === 'GET' && path === '/auth/xjdao/start') return oauth.startXjdao(req, res)
  if (method === 'GET' && path === '/auth/xjdao/callback') return await oauth.callbackXjdao(req, res, url)
  if (method === 'GET' && path === '/auth/semi/start') return oauth.startSemi(req, res)
  if (method === 'GET' && path === '/auth/semi/callback') return await oauth.callbackSemi(req, res, url)
  if (method === 'GET' && path === '/mock/login') return oauth.choose(req, res)
  if (method === 'POST' && path === '/mock/login') {
    checkOrigin(req)
    const cookie = oauth.mockLogin(req)
    res.writeHead(303, { location: '/', 'set-cookie': cookie, 'cache-control': 'no-store' })
    return res.end()
  }

  if (method === 'POST' && path === '/api/logout') {
    checkOrigin(req)
    return oauth.logout(res)
  }

  if (method === 'POST' && (path === '/api/faucet/claim' || path === '/api/demo/faucet/claim')) {
    checkOrigin(req)
    const session = oauth.requireSession(req)
    const result = await rice.claimFaucet(oauth.faucetUserId(session))
    return json(res, 200, { ok: true, ...result })
  }

  const taskMatch = path.match(/^\/api\/tasks\/([a-z0-9-]+)\/(claim|complete)$/)
  if (method === 'POST' && taskMatch) {
    checkOrigin(req)
    const session = oauth.requireSession(req)
    const task = taskById(taskMatch[1])
    if (!task) throw new HttpError(404, '任务不存在')
    if (taskMatch[2] === 'claim') {
      const current = store.getClaim(session.sub, task.id)
      if (current?.status === 'completed') throw new HttpError(409, '该任务已完成')
      const claim = current || { status: 'claimed', at: Date.now() }
      store.setClaim(session.sub, task.id, claim)
      return json(res, 200, { ok: true, claim })
    }
    const body = JSON.parse(req.body || '{}')
    const note = String(body.note || '').trim()
    if (!note) throw new HttpError(422, '请填写任务小结')
    if (note.length > 300) throw new HttpError(422, '任务小结最多 300 字')
    const current = store.getClaim(session.sub, task.id)
    if (!current || current.status !== 'claimed') throw new HttpError(409, '请先领取任务')
    let post = null
    if (body.share) {
      const article = {
        url: body.articleUrl,
        title: body.articleTitle,
        description: body.articleDescription,
      }
      post = await oauth.publish(session, `【稻米任务】${task.title}\n${note}\n#乡建Dao #稻米任务公告栏`, randomUUID(), article)
    }
    const claim = { ...current, status: 'completed', note, completedAt: Date.now(), postUrl: post?.postUrl || null }
    store.setClaim(session.sub, task.id, claim)
    return json(res, 200, { ok: true, claim, post })
  }

  if (method === 'POST' && path === '/api/orders') {
    checkOrigin(req)
    const session = oauth.requireSession(req)
    const body = JSON.parse(req.body || '{}')
    const product = productBySku(String(body.sku || ''))
    if (!product) throw new HttpError(422, '商品不存在')
    const amount = displayPrice(product, config.rice.divisor)
    if (config.demoMode && rice.demoBalance(session.sub) < amount) {
      throw new HttpError(402, `测试余额不足，请先领取 10 ${config.rice.label}`)
    }
    const activeView = myOrders(session.sub).find((order) => order.sku === product.sku && order.status === 'pending' && !order.fulfilledAt)
    let payment
    if (activeView) {
      const active = store.orderByRice(activeView.id)
      payment = await rice.getPayment(active.riceId)
      if (rice.verifyPayment(payment, active)) {
        rice.fulfill(active.riceId, payment.transaction_id)
        return json(res, 200, { ok: true, paid: true, orderId: active.riceId })
      }
      if (!rice.isPaymentActive(payment)) {
        // Previous attempt is expired or closed: start a fresh attempt linked to the same product.
        active.status = payment.status || 'expired'
        store.saveOrder(active)
        payment = await rice.createPayment({
          externalId: `board-${randomUUID()}`,
          amount,
          userId: session.sub,
          sku: product.sku,
          retryOf: active.riceId,
        })
      } else {
        payment = { ...payment, checkout_url: active.checkoutUrl || payment.checkout_url }
      }
    } else {
      payment = await rice.createPayment({
        externalId: `board-${randomUUID()}`,
        amount,
        userId: session.sub,
        sku: product.sku,
      })
    }
    return json(res, 201, { ok: true, checkoutUrl: payment.checkout_url, amount, pointLabel: config.rice.label })
  }

  if (method === 'GET' && path === '/rice/return') {
    const riceId = url.searchParams.get('rice_order_id')
    if (!riceId) return html(res, 400, shell('缺少订单号', '<p>请从 Rice 收银台返回。</p>', 'warn'))
    try {
      const session = oauth.requireSession(req)
      const order = await settle(riceId, session)
      if (order?.fulfilledAt) {
        return html(res, 200, shell('付款成功', `<p>已收到 ${escape(config.rice.label)} 付款，商品已记入你的订单。</p><p>交易编号 <code>${escape(order.transactionId?.slice(-12) || '')}</code></p>`, 'ok'))
      }
      return html(res, 200, shell('等待到账确认', '<p>订单尚未确认到账，可以刷新本页重新查单。</p><p><a href="">刷新查单</a></p>', 'warn'))
    } catch (error) {
      return html(res, error.status || 502, shell('查单遇到问题', `<p>${escape(error.message)}</p>`, 'error'))
    }
  }

  const checkoutMatch = path.match(/^\/mock\/checkout\/(demo-[a-f0-9-]+)(?:\/(confirm|cancel))?$/)
  const checkoutId = checkoutMatch?.[1]
  if (method === 'GET' && checkoutMatch && !checkoutMatch[2]) {
    const order = store.orderByRice(checkoutId)
    const session = oauth.sessionFrom(req)
    if (!order) return html(res, 404, shell('订单不存在', '<p>请返回公告栏重新购买。</p>', 'error'))
    if (!session || session.sub !== order.userId) return html(res, 403, shell('请先登录', '<p>请使用下单账号登录后再付款。</p>', 'warn'))
    const product = productBySku(order.sku)
    return html(res, 200, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>模拟收银台 · 稻米任务公告栏</title><style>body{font-family:system-ui,sans-serif;background:#f7f6f0;color:#26372c;margin:0;padding:40px}main{max-width:520px;margin:auto;background:#fff;border:1px solid #e2e4d8;border-radius:18px;padding:32px}.warn{background:#fff5dd;border:1px solid #e9c87a;padding:12px;border-radius:8px;font-size:14px;color:#7a5300}.row{display:flex;justify-content:space-between;padding:14px 0;border-bottom:1px solid #eceee5}button{width:100%;padding:13px;margin-top:18px;border-radius:10px;border:1px solid #2d6a4f;background:#2d6a4f;color:#fff;cursor:pointer;font-size:15px}.ghost{background:#fff;color:#4d5b51;border-color:#d6d9cd}</style><main><h1>模拟 Rice 收银台</h1><p class="warn">仅用于本地开发演示，不产生真实积分转账。</p><div class="row"><span>商品</span><strong>${escape(product?.name || order.sku)}</strong></div><div class="row"><span>应付</span><strong>${order.amount} ${escape(config.rice.label)}</strong></div><div class="row"><span>可用</span><strong>${rice.demoBalance(session.sub)} ${escape(config.rice.label)}</strong></div><form method="post" action="/mock/checkout/${order.riceId}/confirm"><button>确认付款</button></form><form method="post" action="/mock/checkout/${order.riceId}/cancel"><button class="ghost">取消订单</button></form></main></html>`)
  }
  if (method === 'POST' && checkoutMatch && path.endsWith('/confirm')) {
    checkOrigin(req)
    const session = oauth.requireSession(req)
    const order = rice.payDemo(checkoutId)
    if (order.userId !== session.sub) throw new HttpError(403, '这不是当前账号的订单')
    res.writeHead(303, { location: `/rice/return?rice_order_id=${encodeURIComponent(order.riceId)}`, 'cache-control': 'no-store' })
    return res.end()
  }
  if (method === 'POST' && checkoutMatch && path.endsWith('/cancel')) {
    checkOrigin(req)
    const session = oauth.requireSession(req)
    const order = rice.failDemoPayment(checkoutId)
    if (!order || order.userId !== session.sub) throw new HttpError(403, '这不是当前账号的订单')
    return oauth.logout(res)
  }

  throw new HttpError(404, '页面不存在')
}

createServer(async (req, res) => {
  try {
    if (['POST', 'PUT', 'PATCH'].includes(req.method)) await readBody(req)
    await handle(req, res)
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500
    const message = status === 500 ? '服务暂时不可用' : error.message
    if (status === 500) console.error(error)
    if (req.url?.startsWith('/api/')) return json(res, status, { ok: false, error: message })
    return html(res, status, shell('操作未完成', `<p>${escape(message)}</p>`, 'error'))
  }
}).listen(config.port, config.bind, () => {
  console.log(`${config.appName} running at ${config.publicOrigin}`)
  console.log(config.demoMode ? 'Demo mode: mock login + mock Rice checkout' : 'Live mode: xjdao OAuth + Rice payments')
})

const reconTimer = setInterval(async () => {
  for (const order of store.allOrders()) {
    if (order.fulfilledAt || order.status !== 'pending' || order.expiresAt < Date.now() - 10 * 60 * 1000) continue
    try {
      await settle(order.riceId, null)
    } catch {
      // Reconciliation is best-effort; the next tick or browser return will retry.
    }
  }
}, 20_000)
reconTimer.unref()
