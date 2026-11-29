import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { config } from './config.mjs'

const file = join(config.dataDir, 'store.json')
const empty = () => ({ claims: {}, orders: {}, balances: {}, faucetClaims: {}, posts: [], completed: {} })

mkdirSync(config.dataDir, { recursive: true })
let state = empty()
if (existsSync(file)) {
  try {
    state = { ...empty(), ...JSON.parse(readFileSync(file, 'utf8')) }
  } catch {
    state = empty()
  }
}

export function save() {
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8')
  renameSync(temp, file)
}

export function allOrders() {
  return Object.values(state.orders)
}

export function orderByExternal(externalId) {
  return allOrders().find((order) => order.externalId === externalId)
}

export function orderByRice(riceId) {
  return state.orders[riceId] || null
}

export function saveOrder(order) {
  state.orders[order.riceId] = order
  save()
  return order
}

export function claimKey(userId, taskId) {
  return `${userId}:${taskId}`
}

export function getClaim(userId, taskId) {
  return state.claims[claimKey(userId, taskId)] || null
}

export function setClaim(userId, taskId, value) {
  state.claims[claimKey(userId, taskId)] = value
  save()
  return value
}

export function myClaims(userId) {
  const prefix = `${userId}:`
  return Object.fromEntries(
    Object.entries(state.claims)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => [key.slice(prefix.length), value]),
  )
}

export function balance(userId) {
  return state.balances[userId] || 0
}

export function setBalance(userId, value) {
  state.balances[userId] = value
  save()
}

export function faucetClaim(userId) {
  return state.faucetClaims[userId] || null
}

export function faucetClaimed(userId) {
  return Boolean(faucetClaim(userId))
}

export function markFaucetClaimed(userId, detail = {}) {
  const existing = faucetClaim(userId)
  state.faucetClaims[userId] = typeof existing === 'object' && existing
    ? { ...existing, ...detail }
    : { at: typeof existing === 'number' ? existing : Date.now(), ...detail }
  save()
  return state.faucetClaims[userId]
}

export function addPost(post) {
  state.posts.unshift(post)
  state.posts = state.posts.slice(0, 100)
  save()
  return post
}

export function myPosts(userId) {
  return state.posts.filter((post) => post.userId === userId).slice(0, 20)
}

export function snapshot() {
  return state
}
