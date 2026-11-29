import { randomUUID } from 'node:crypto'
import { config } from './config.mjs'
import * as store from './store.mjs'

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function apiRequest(base, path, { method = 'GET', body, key = config.rice.key } = {}) {
  const response = await fetch(new URL(path, base), {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    let code = ''
    try { code = JSON.parse(text)?.error || '' } catch { /* ignore */ }
    const messages = {
      invalid_app_credential: '收款应用凭证无效，请检查 RICE_PAYMENT_KEY',
      invalid_credential: 'Faucet 应用凭证无效，请检查 FAUCET_APP_KEY',
      not_found: '支付订单不存在',
      idempotency_conflict: '支付尝试参数冲突，请重新下单',
      invalid_order: '支付订单参数不合法',
      payee_unavailable: '收款钱包暂不可用，请联系管理员',
      budget_exhausted: '积分发放预算已用完',
    }
    throw new HttpError(response.status, messages[code] || `Rice 返回 HTTP ${response.status}${text ? `：${text.slice(0, 120)}` : ''}`)
  }
  const json = await response.json().catch(() => ({}))
  return json.data || json
}

function riceRequest(path, options) {
  return apiRequest(config.rice.api, path, options)
}

function checkPayee(payment) {
  if (!config.rice.payeeId) return
  if (!payment?.payee_account_id) throw new HttpError(502, 'Rice 订单未返回收款钱包 ID，无法完成校验')
  if (payment.payee_account_id !== config.rice.payeeId) throw new HttpError(502, 'Rice 订单收款钱包与配置不一致')
}

export function isPaymentActive(payment) {
  if (!payment || payment.status !== 'pending') return false
  const expires = Date.parse(payment.expires_at)
  return !Number.isFinite(expires) || expires > Date.now()
}

function publicPayment(order) {
  return {
    id: order.riceId,
    external_order_id: order.externalId,
    status: order.status,
    point_id: order.pointId,
    amount: String(order.amount),
    expires_at: new Date(order.expiresAt).toISOString(),
    checkout_url: order.checkoutUrl,
    transaction_id: order.transactionId || undefined,
  }
}

export async function createPayment({ externalId, amount, userId, sku, retryOf = null }) {
  if (!externalId || !/^[A-Za-z0-9._:-]{1,255}$/.test(externalId)) throw new HttpError(422, '外部订单号格式不正确')
  if (!Number.isSafeInteger(amount) || amount < 1) throw new HttpError(422, '金额必须是正整数')

  const existing = store.orderByExternal(externalId)
  if (existing) {
    if (existing.amount !== amount || existing.userId !== userId || existing.sku !== sku) {
      throw new HttpError(409, '同一支付尝试的订单信息不能改变')
    }
    return publicPayment(existing)
  }

  if (config.demoMode) {
    const riceId = `demo-${randomUUID()}`
    const order = {
      riceId,
      externalId,
      sku,
      retryOf,
      userId,
      amount,
      pointId: config.rice.pointId,
      status: 'pending',
      checkoutUrl: `${config.publicOrigin}/mock/checkout/${riceId}`,
      createdAt: Date.now(),
      expiresAt: Date.now() + 30 * 60 * 1000,
      transactionId: null,
      fulfilledAt: null,
    }
    store.saveOrder(order)
    return publicPayment(order)
  }

  if (!config.rice.key) throw new HttpError(503, '尚未配置收款应用密钥')
  if (!config.rice.pointId) throw new HttpError(503, '尚未配置收款积分资产 ID（稻米 point_id）')
  const result = await riceRequest('/v1/payment-intents', {
    method: 'POST',
    body: { external_order_id: externalId, amount: String(amount) },
  })
  if (typeof result.id !== 'string' || !result.id) throw new HttpError(502, 'Rice 未返回支付订单 ID')
  if (result.external_order_id !== externalId) throw new HttpError(502, 'Rice 订单外部号不匹配')
  if (result.point_id !== config.rice.pointId) throw new HttpError(502, 'Rice 订单积分与配置不一致')
  if (String(result.amount) !== String(amount)) throw new HttpError(502, 'Rice 订单金额与本地订单不一致')
  if (result.status && result.status !== 'pending') throw new HttpError(502, `Rice 订单状态异常：${result.status}`)

  let checkout
  try {
    checkout = new URL(result.checkout_url)
  } catch {
    throw new HttpError(502, 'Rice 返回的收银台地址无效')
  }
  if (checkout.origin !== config.rice.checkout || !checkout.pathname.startsWith('/point-checkout/')) {
    throw new HttpError(502, '收银台地址不在配置的 Rice 站点')
  }
  checkPayee(result)
  const order = {
    riceId: result.id,
    payeeId: result.payee_account_id || config.rice.payeeId || null,
    externalId,
    sku,
    retryOf,
    userId,
    amount,
    pointId: result.point_id,
    status: result.status || 'pending',
    checkoutUrl: result.checkout_url,
    createdAt: Date.now(),
    expiresAt: Date.parse(result.expires_at) || Date.now() + 30 * 60 * 1000,
    transactionId: null,
    fulfilledAt: null,
  }
  store.saveOrder(order)
  return publicPayment(order)
}

export async function getPayment(riceId) {
  if (!riceId || typeof riceId !== 'string') throw new HttpError(422, '支付订单号格式不正确')
  if (config.demoMode) {
    const order = store.orderByRice(riceId)
    if (!order) throw new HttpError(404, '支付订单不存在')
    return publicPayment(order)
  }
  const result = await riceRequest(`/v1/payment-intents/${encodeURIComponent(riceId)}`)
  if (result.id !== riceId) throw new HttpError(502, 'Rice 查单 ID 不匹配')
  checkPayee(result)
  return result
}

export function verifyPayment(payment, local) {
  if (payment.id !== local.riceId) throw new HttpError(422, '支付订单 ID 不匹配')
  if (payment.external_order_id !== local.externalId) throw new HttpError(422, '外部订单号不匹配')
  if (payment.point_id !== config.rice.pointId) throw new HttpError(422, '积分资产不匹配')
  if (String(payment.amount) !== String(local.amount)) throw new HttpError(422, '金额不匹配')
  if (config.rice.payeeId && payment.payee_account_id !== config.rice.payeeId) throw new HttpError(422, '收款钱包不匹配')
  if (payment.status !== 'succeeded' || typeof payment.transaction_id !== 'string' || !payment.transaction_id) return false
  return true
}

export function fulfill(riceId, transactionId) {
  const order = store.orderByRice(riceId)
  if (!order) return null
  if (order.fulfilledAt) {
    if (order.transactionId === transactionId) return order
    throw new HttpError(409, '订单已由另一笔交易交付')
  }
  if (transactionId && store.allOrders().some((item) => item.riceId !== riceId && item.transactionId === transactionId)) {
    throw new HttpError(409, '该交易号已被其他订单使用')
  }
  order.transactionId = transactionId
  order.status = 'succeeded'
  order.fulfilledAt = Date.now()
  store.saveOrder(order)
  return order
}

export function failDemoPayment(riceId) {
  const order = store.orderByRice(riceId)
  if (!order || !config.demoMode) return null
  order.status = 'canceled'
  store.saveOrder(order)
  return order
}

export function demoBalance(userId) {
  return store.balance(userId)
}

export function claimDemoFaucet(userId) {
  if (!config.demoMode) throw new HttpError(404, '请通过积分领取页领取')
  if (!userId) throw new HttpError(401, '请先登录')
  if (store.faucetClaimed(userId)) return { balance: store.balance(userId), claimed: true }
  store.setBalance(userId, store.balance(userId) + 10)
  store.markFaucetClaimed(userId)
  return { balance: store.balance(userId), claimed: true }
}

export async function claimFaucet(userId) {
  if (!userId) throw new HttpError(401, '请先登录')
  if (config.demoMode) return claimDemoFaucet(userId)

  const existing = store.faucetClaim(userId)
  if (existing) {
    return {
      balance: null,
      claimed: true,
      amount: existing.amount ?? null,
      transactionId: existing.transactionId || null,
    }
  }
  if (!config.faucet.appId || !config.faucet.appKey) {
    throw new HttpError(503, '尚未配置 Faucet 应用钱包，请前往领取页')
  }
  const result = await apiRequest(
    config.faucet.api,
    `/v1/faucet-apps/${encodeURIComponent(config.faucet.appId)}/claims`,
    { method: 'POST', body: { user_id: userId }, key: config.faucet.appKey },
  )
  if (!result.transaction_id || result.amount == null) throw new HttpError(502, 'Faucet 返回的领取结果无效')
  const amount = Number(result.amount)
  if (!Number.isSafeInteger(amount) || amount < 1) throw new HttpError(502, 'Faucet 返回的领取金额无效')
  store.markFaucetClaimed(userId, { transactionId: result.transaction_id, amount })
  return { balance: null, claimed: true, amount, transactionId: result.transaction_id }
}

export function payDemo(riceId) {
  if (!config.demoMode) throw new HttpError(404, '该方法只在本地演示可用')
  const order = store.orderByRice(riceId)
  if (!order) throw new HttpError(404, '支付订单不存在')
  if (order.status !== 'pending') throw new HttpError(409, '订单已结束，请重新购买')
  if (order.expiresAt < Date.now()) throw new HttpError(409, '订单已过期')
  if (store.balance(order.userId) < order.amount) throw new HttpError(402, '稻米余额不足，请先领取')
  store.setBalance(order.userId, store.balance(order.userId) - order.amount)
  order.status = 'succeeded'
  order.transactionId = `demo-txn-${randomUUID()}`
  store.saveOrder(order)
  return order
}
