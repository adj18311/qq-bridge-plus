// OneBot may stay connected across account logout or a non-fatal decode
// error. An old get_login_info response can never confirm a newer epoch.
export function createLoginRecovery({bot, connection, health, stopping, publish, retry, cancel, fault}) {
  let revision=0, statusRevision=0, timer, attempt=0, running=false, confirmed=false
  // A partial upgrade cannot heal by polling OneBot. Keep the identity
  // revoked, report the missing interface once and leave the socket alone.
  const missing=['verifyOpen','suspend'].filter(name=>typeof connection?.[name]!=='function')
  if (missing.length) fault(`桥接登录组件版本不一致，qzone-connection-epoch-runtime.mjs 缺少 ${missing.join('、')}。请同步同一版本的桥接文件后重启桥接。`)
  const usable=()=>!missing.length && !stopping() && bot.isConnected === true && health.connected && health.accountOnline !== false
  function invalidate() {
    revision++
    statusRevision++
    cancel(timer)
    timer=undefined
    running=confirmed=false
    attempt=0
    publish(null)
  }
  function later(reason) {
    if (!usable() || timer || confirmed) return
    const wait=Math.min(30000,1000 * 2 ** Math.min(attempt++,5))
    timer=retry(()=>{timer=undefined;return probe()},wait)
    timer?.unref?.()
    if (attempt===1) fault(`SnowLuma 登录身份未确认（${reason}），将在连接有效时自动重试。`)
  }
  async function probe() {
    if (running || confirmed || timer || !usable()) return
    const stamp=revision
    running=true
    let reason='get_login_info 调用失败'
    try {
      const info=await bot.getLoginInfo({timeoutMs:8000})
      if (stamp!==revision || !usable()) return
      reason='get_login_info 返回的账号无效'
      const account=info?.user_id
      if (!['string','number'].includes(typeof account) || !/^[1-9]\d*$/.test(String(account)) ||
          !Number.isSafeInteger(Number(account))) return
      reason='连接状态校验失败'
      const epoch=connection.verifyOpen()
      if (!Number.isSafeInteger(epoch) || epoch<1 || epoch!==connection.current()) return
      confirmed=true
      attempt=0
      publish({epoch,account},info.nickname)
    } catch {
      // Never put an SDK error, account or response body into these logs.
      if (confirmed && stamp===revision) fault('SnowLuma 登录身份已确认，但桥接刷新会话失败。')
    } finally {
      if (stamp===revision) {
        running=false
        if (!confirmed) later(reason)
      }
    }
  }
  function online(value) {
    if (typeof value!=='boolean' || !health.connected || stopping()) return
    statusRevision++
    const previous=health.accountOnline
    health.accountOnline=value
    if (value===false && previous!==false) {
      if (!missing.length) connection.suspend()
      invalidate()
    } else if (value) void probe()
  }
  return Object.freeze({
    // The epoch observer is installed before any of these event handlers.
    open(){invalidate();void probe()},
    close:invalidate,
    error(){invalidate();later('连接异常')},
    online,
    statusProbe(){
      const stamp=++statusRevision
      return value=>{if (stamp===statusRevision) online(value)}
    }
  })
}
