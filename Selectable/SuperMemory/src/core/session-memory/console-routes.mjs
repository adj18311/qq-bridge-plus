import { normalizeConsoleSettings, mergeConsoleSettings } from './console-settings.mjs'

export const CONSOLE_PREFIX = '/api/console/supermemory'
export const CONSOLE_PATHS = Object.freeze([
  CONSOLE_PREFIX + '/config',
  CONSOLE_PREFIX + '/status',
  CONSOLE_PREFIX + '/logs',
  CONSOLE_PREFIX + '/deprecated',
  CONSOLE_PREFIX + '/takeover/release-all',
  CONSOLE_PREFIX + '/recover-paused',
  CONSOLE_PREFIX + '/recover-interrupted',
  CONSOLE_PREFIX + '/replace-session',
])

const METHODS = Object.freeze({
  [CONSOLE_PREFIX + '/config']: Object.freeze(['GET', 'PUT']),
  [CONSOLE_PREFIX + '/status']: Object.freeze(['GET']),
  [CONSOLE_PREFIX + '/logs']: Object.freeze(['GET']),
  [CONSOLE_PREFIX + '/deprecated']: Object.freeze(['GET']),
  [CONSOLE_PREFIX + '/takeover/release-all']: Object.freeze(['POST']),
  [CONSOLE_PREFIX + '/recover-paused']: Object.freeze(['POST']),
  [CONSOLE_PREFIX + '/recover-interrupted']: Object.freeze(['POST']),
  [CONSOLE_PREFIX + '/replace-session']: Object.freeze(['POST']),
})

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const errorBody = (error = 'invalid-request') => ({ ok: false, error })

export function createConsoleRoutes({ host }) {
  if (!isObject(host) || typeof host.isAdminRequest !== 'function'
    || typeof host.readConfig !== 'function' || typeof host.saveConfig !== 'function'
    || typeof host.snapshot !== 'function' || typeof host.readLogs !== 'function'
    || typeof host.listDeprecated !== 'function' || typeof host.releaseAllTakeovers !== 'function')
    throw Error('SUPERMEMORY_CONSOLE_HOST_REQUIRED')

  async function handle(req, res, url, handles) {
    const sendJson = handles?.sendJson
    const readBody = handles?.readBody
    if (typeof sendJson !== 'function' || typeof readBody !== 'function')
      throw Error('SUPERMEMORY_CONSOLE_HANDLES_REQUIRED')
    const pathname = url.pathname
    const method = String(req?.method ?? 'GET').toUpperCase()
    if (!Object.hasOwn(METHODS, pathname) || !METHODS[pathname].includes(method)) {
      sendJson(errorBody('not-found'), 404)
      return
    }
    let admin = false
    try { admin = host.isAdminRequest(req) === true } catch { admin = false }
    if (!admin) {
      if (method === 'GET' && pathname === CONSOLE_PREFIX + '/status') {
        try {
          const key = host.sessionForRequest?.(req)
          if (key) {
            const { sessions } = host.snapshot(key)
            sendJson({ ok:true, sessions:sessions.filter(row=>row.key===key).map(({key,status})=>({key,status})) })
            return
          }
        } catch { /* fall through to deny */ }
      }
      sendJson(errorBody('admin-required'), 403)
      return
    }
    try {
      if (pathname === CONSOLE_PREFIX + '/config' && method === 'GET') {
        sendJson({ ok: true, config: normalizeConsoleSettings(host.readConfig()) })
        return
      }
      if (pathname === CONSOLE_PREFIX + '/config' && method === 'PUT') {
        const body = await readBody()
        if (host.isAdminRequest(req)!==true) return sendJson(errorBody('admin-required'),403)
        const patch = isObject(body?.config) && Object.keys(body).length===1 ? body.config : body
        if (!isObject(patch) || !Object.keys(patch).length) throw Error('CONSOLE_SETTINGS_INVALID')
        const next = mergeConsoleSettings(host.readConfig(),patch)
        sendJson({ ok: true, config: await host.saveConfig(next) })
        return
      }
      if (pathname === CONSOLE_PREFIX + '/status') {
        sendJson({ ok: true, ...host.snapshot() })
        return
      }
      if (pathname === CONSOLE_PREFIX + '/logs') {
        const since = url.searchParams.get('since') ?? ''
        sendJson({ ok: true, ...host.readLogs({ since }) })
        return
      }
      if (pathname === CONSOLE_PREFIX + '/deprecated') {
        sendJson({ ok: true, directories: host.listDeprecated() })
        return
      }
      if (pathname === CONSOLE_PREFIX + '/replace-session' || pathname === CONSOLE_PREFIX + '/recover-interrupted') {
        const body=await readBody()
        if (host.isAdminRequest(req)!==true) return sendJson(errorBody('admin-required'),403)
        if (!isObject(body) || Object.keys(body).length!==2 || typeof body.key!=='string' ||
            !/^(?:private|group):[1-9]\d*$/.test(body.key) || typeof body.version!=='string' ||
            !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(body.version))
          return sendJson(errorBody(),400)
        if (pathname === CONSOLE_PREFIX + '/recover-interrupted') {
          const result=await host.resumeInterrupted(body.key,body.version)
          return result.ok ? sendJson(result) : sendJson(result,409)
        }
        const result=await host.replaceSession(body.key,body.version)
        if (result.state==='READY') return sendJson({ok:true,state:'READY'})
        const conflict=result.state==='BLOCKED'||result.state==='PAUSED'
        const error=result.state==='PAUSED'?'replacement-paused':conflict?'replacement-blocked':'replacement-failed'
        return sendJson({...errorBody(error),reason:result.reason},conflict?409:500)
      }
      if (pathname === CONSOLE_PREFIX + '/takeover/release-all' || pathname === CONSOLE_PREFIX + '/recover-paused') {
        const body = await readBody()
        if (host.isAdminRequest(req)!==true) return sendJson(errorBody('admin-required'),403)
        if (!isObject(body) || Object.keys(body).length) return sendJson(errorBody(),400)
        const result = pathname === CONSOLE_PREFIX + '/recover-paused' ? await host.recoverPaused() : await host.releaseAllTakeovers()
        sendJson({ ok: true, ...result })
        return
      }
    } catch (error) {
      const code = error?.message === 'CONSOLE_SETTINGS_INVALID' ? 'invalid-config' : 'operation-failed'
      sendJson(errorBody(code), code === 'invalid-config' ? 400 : 500)
      return
    }
    sendJson(errorBody('not-found'), 404)
  }

  return Object.freeze({ handle })
}
