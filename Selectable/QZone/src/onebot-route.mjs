/**
 * Local QZone OneBot forwarding route.
 *
 * The route owns HTTP request ordering and response semantics. The bridge supplies
 * policy/configuration and transport functions through deps so this module does
 * not import the Basic implementation.
 *
 * @param {object} deps
 * @param {Function} deps.authorizeQzoneOnebotRequest
 * @param {Function} deps.validateQzoneOnebotBody
 * @param {Function} deps.buildQzoneOnebotEnvelope
 * @param {Function} deps.getToken
 * @param {Function} deps.isWriteEnabled
 * @param {Function} deps.businessActionOf
 * @param {Function} deps.isBotReady
 * @param {Function} deps.request
 * @param {Function} deps.log
 * @returns {(req: object, res: object, url: URL, handles: {sendJson: Function, readBody: Function}) => Promise<void>}
 */
export function createQzoneOnebotRoute(deps) {
  const {
    authorizeQzoneOnebotRequest,
    validateQzoneOnebotBody,
    buildQzoneOnebotEnvelope,
    getToken,
    isWriteEnabled,
    businessActionOf,
    isBotReady,
    request,
    requestWrite,
    getConnection,
    log
  } = deps;

  return async function handleQzoneOnebot(req, res, url, { sendJson, readBody }) {
    try {
      if (url.pathname === '/api/qzone/connection') {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET');
          sendJson({ ok: false, code: 'method-not-allowed' }, 405);
          return;
        }
        const auth = authorizeQzoneOnebotRequest(req.headers, getToken());
        if (!auth.ok) {
          sendJson({ ok: false, code: auth.code }, auth.status);
          return;
        }
        res.setHeader('Cache-Control', 'no-store');
        const connection = getConnection?.();
        if (!connection) {
          sendJson({ ok: false, code: 'onebot-unavailable' }, 503);
          return;
        }
        sendJson({ ok: true, connection });
        return;
      }
      if (req.method !== 'POST') {
        // Allow is required for 405 and this check precedes token validation.
        res.setHeader('Allow', 'POST');
        sendJson({ ok: false, error: 'method-not-allowed', code: 'method-not-allowed' }, 405);
        return;
      }

      // Keep the route's JSON requirement before its independent Bearer-token gate.
      if (!String(req.headers['content-type'] ?? '').toLowerCase().includes('application/json')) {
        sendJson({ ok: false, error: '请求必须是 application/json', code: 'unsupported-media-type' }, 415);
        return;
      }

      const authorized = authorizeQzoneOnebotRequest(req.headers, getToken());
      if (!authorized.ok) {
        sendJson({ ok: false, error: authorized.message, code: authorized.code }, authorized.status);
        return;
      }

      let forwardBody;
      try {
        forwardBody = await readBody();
      } catch (error) {
        // readBody errors contain only generic body diagnostics, never request contents.
        sendJson({ ok: false, error: error?.message ?? '请求体不可读', code: error?.code ?? 'invalid-body' },
          Number(error?.statusCode) || 400);
        return;
      }

      const writeAdmitEnabled = isWriteEnabled() === true;
      const claimedWriteAction = typeof forwardBody?.action === 'string'
        && businessActionOf(forwardBody.action) !== null;

      // Keep the disabled-write refusal before validation so malformed write payloads
      // preserve the established 403 write-channel-not-wired response.
      if (!writeAdmitEnabled && claimedWriteAction) {
        sendJson({ ok: false, error: '写动作尚未接入审批/预留/B2 执行边界：本端点不提供写代理入口',
          code: 'write-channel-not-wired' }, 403);
        return;
      }

      if (writeAdmitEnabled && claimedWriteAction) {
        if (Object.keys(forwardBody).some(key => !['action', 'params', 'connection'].includes(key))) {
          sendJson({ ok: false, code: 'invalid-body' }, 400);
          return;
        }
        const writeShaped = validateQzoneOnebotBody({
          action: forwardBody.action,
          params: forwardBody.params
        });
        if (!writeShaped.ok) {
          sendJson({ ok: false, error: writeShaped.message, code: writeShaped.code }, writeShaped.status);
          return;
        }
        if (!isBotReady()) {
          sendJson({ ok: false, error: 'OneBot 客户端尚未就绪，请稍后重试', code: 'onebot-unavailable' }, 503);
          return;
        }

        let writeResponse;
        try {
          // Send the normalized contract params, never the original request object.
          const operation = requestWrite?.(writeShaped.action, writeShaped.params, forwardBody.connection);
          if (operation == null) {
            sendJson({ ok: false, error: 'QZone connection unavailable or changed', code: 'connection-changed' }, 409);
            return;
          }
          writeResponse = await operation;
        } catch (error) {
          log(`QQ 空间写入失败（${forwardBody.action}）：${error?.message ?? error}`);
          sendJson({ ok: false, error: 'OneBot 请求失败', code: 'onebot-request-failed' }, 502);
          return;
        }

        const writeEnvelope = buildQzoneOnebotEnvelope(writeResponse);
        if (writeEnvelope === null) {
          log(`QQ 空间写入返回了无法识别的响应形状（${forwardBody.action}）`);
          sendJson({ ok: false, error: 'OneBot 响应不可识别', code: 'onebot-response-invalid' }, 502);
          return;
        }
        sendJson(writeEnvelope);
        return;
      }

      const validated = validateQzoneOnebotBody(forwardBody);
      if (!validated.ok) {
        sendJson({ ok: false, error: validated.message, code: validated.code }, validated.status);
        return;
      }
      if (!isBotReady()) {
        sendJson({ ok: false, error: 'OneBot 客户端尚未就绪，请稍后重试', code: 'onebot-unavailable' }, 503);
        return;
      }

      let apiResponse;
      try {
        apiResponse = await request(validated.action, validated.params);
      } catch (error) {
        // Log only the action and error; do not log params, which may include message text.
        log(`QQ 空间转发失败（${validated.action}）：${error?.message ?? error}`);
        sendJson({ ok: false, error: 'OneBot 请求失败', code: 'onebot-request-failed' }, 502);
        return;
      }

      const envelope = buildQzoneOnebotEnvelope(apiResponse);
      if (envelope === null) {
        log(`QQ 空间转发返回了无法识别的响应形状（${validated.action}）`);
        sendJson({ ok: false, error: 'OneBot 响应不可识别', code: 'onebot-response-invalid' }, 502);
        return;
      }
      // Return only the whitelisted OneBot envelope fields.
      sendJson(envelope);
    } catch (error) {
      log(`QQ 空间转发端点内部错误：${error?.message ?? error}`);
      try {
        sendJson({ ok: false, error: '转发端点内部错误', code: 'onebot-forward-internal' }, 500);
      } catch {}
    }
  };
}
