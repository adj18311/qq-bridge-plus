// Composition: host APPROVAL (B3) + durable CLAIM (B2) + the reviewed offline WRITE PATH.
//
// WHAT THIS MODULE IS
// -------------------
// One entry point, `writeOp()`, that answers a single question honestly:
//
//     is the write about to be sent EXACTLY the business operation a host approved, and has this
//     (account, session, request, call) quadruple been claimed before anything leaves the process?
//
// It adds NO policy of its own. Specifically it does NOT re-implement any of the write path's own
// controls — the H3 health gate, the atomic reservation (daily cap / 2h publish interval / global
// 3min comment interval / same-post like de-duplication) and the final authorisation check all
// still run INSIDE `writePath.write()`, on the state committed at that moment. Duplicating them
// here would create a second rule source that can drift, and a refusal decided by the copy would
// report the wrong stage to every downstream consumer (`mapWriteResult` in
// `qzone-write-observability-offline.mjs` maps on `stage`).
//
// WHAT IT ADDS, IN ORDER
// ----------------------
//   step 0a   the request frame (exact keys, own data properties, plain object)
//   step 0b   MAP the MCP business input onto the facade's field names — and REFUSE when that
//             mapping would drop or invent a field (see "THE MAPPING" below)
//   step 1    `authorizer.prepare(...)` — the host is asked about the FROZEN operation; `null` is a
//             refusal, never a retry
//   step 2    `authorizer.verify(ticket, expected)` — is this still the approved operation?
//   step 3    `authorizer.claim(ticket, expected)` — the ONE durable B2 claim
//   step 3b   re-map FROM THE APPROVED SNAPSHOT and compare with step 0b, so a mutation of the
//             caller's object between `prepare` and the send cannot change what goes out
//   step 4    `writePath.write(...)` — the reviewed chain, unchanged, exactly once
//   finally   `authorizer.finish(ticket)` — retire the ticket; the B2 claim STAYS
//
// WHY THE CLAIM COMES BEFORE THE RESERVATION (and not after)
// ----------------------------------------------------------
// The B2 claim answers "may I send at all"; the reservation answers "may I spend quota on this".
// Claiming first means this composition can never hand a send permit to a caller whose quadruple
// was already used — the one fact B2 exists to enforce. The price is declared and observable: if
// the write path then refuses (tool disabled, cap reached, interval, duplicate like), the B2 claim
// has ALREADY been taken and is NOT released.
//
// Releasing it would be the dangerous direction. A claim is evidence that the call may have been
// executed; a refusal DOWNSTREAM of the claim is not evidence that nothing was sent, and
// `qzone-replay-claim-offline.mjs` has no undo path on purpose. This module never builds one.
//
// WHAT THIS MODULE DOES NOT DO (do not describe it as if it did)
// --------------------------------------------------------------
//   · No refund, no retry, no replay. A transport throw is classified by the write path as
//     `outcome:'unknown'`; the claim stays, the quota stays spent, nothing re-fires.
//   · No audit row, no failure counter, no circuit breaker. Those live in their own modules and
//     must be composed explicitly.
//   · No coverage of `id` / `source`. The approval binds the MCP BUSINESS input (action, target,
//     post id, body). The facade's `id` (quota + replay key) and `source` (audit provenance) have
//     no MCP counterpart; a tampered `id` changes WHICH quota entry is burned, never WHAT is sent.
//   · No transport. The platform call is the injected transport of the write path; this module
//     contains no HTTP / OneBot / socket code.
//   · No production wiring. Nothing under `src/bridge.js` or the runtime references it.
//
// THE MAPPING — and the gaps that make two actions UNMAPPABLE
// -----------------------------------------------------------
// The authorizer's `input` is the MCP business input (`qzone-mcp-contract.mjs`); the facade uses a
// different set of names. Both sides are read-only here, so the translation lives in ONE table
// (`MCP_TO_FACADE`) and every field the destination cannot carry is a REFUSAL — never a silent
// drop, never an invented default.
//
//   action    MCP input                                  facade parameters
//   --------  -----------------------------------------  -----------------------------------------
//   comment   tid, target_uin, content                    postId <- tid
//                                                         target <- target_uin
//                                                         content <- content
//   like      tid, target_uin  (abstime OPTIONAL)          postId <- tid
//                                                         target <- target_uin
//
//   publish   content, ugc_right, target_uins            ** UNMAPPABLE **
//   reply     tid, target_uin, content, comment_id,       ** UNMAPPABLE **
//             comment_uin, reply_uin, reply_name
//
// WHY publish IS REFUSED — `ugc_right` (and `target_uins`) has no facade field. The facade's
// frozen `dispatch` is `{id, action, kind, target, postId, source, content, commentId?}` and
// nothing else; `qzone-write-path-offline.mjs` says so at `snapshotRequest` and deliberately does
// not call the platform builder for `publish` because the builder requires an explicit visibility
// the facade cannot carry. Approving `{content, ugc_right:16, target_uins:[...]}` and then
// executing a publish with no visibility would approve ONE operation and perform ANOTHER — exactly
// the defect the approval exists to prevent. So: `unmappable-action`, with the gap named.
//
// WHY reply IS REFUSED — `comment_uin` (the parent comment's author; REQUIRED by both the MCP
// schema and `buildQzoneOnebotWriteRequest`) has no facade field. `comment_id` → `commentId` maps
// fine, but dropping `comment_uin` would silently change the business operation (the platform call
// would lack the reply target's author), and `reply_uin` / `reply_name` have no facade field at
// all. So: `unmappable-action`.
//
// WHY `like` + `abstime` IS REFUSED — `abstime` is an OPTIONAL like field (the platform's own time
// hint) with no facade counterpart. Accepting it and sending without it would be a silent drop of
// caller-supplied business data, so it is `unmappable-field`. A like WITHOUT `abstime` maps fully
// and is supported.
//
// ONE INTENTIONAL NORMALISATION, declared: `target_uin` may be a positive integer OR its canonical
// decimal string (the MCP schema allows both) while the facade requires a decimal STRING. Both
// spellings name the SAME QQ account — `qzone-onebot-write-contract.mjs`'s own `qq()` turns either
// into the same Number — so this module canonicalises to the decimal string. The approved identity
// and the sent identity remain the same account; nothing is invented. `tid` is passed through
// untouched (the facade validates it with the builder's own id rule).

import { allowedFieldsFor } from './qzone-onebot-write-contract.mjs';
import { validateQzoneMcpInput } from './qzone-mcp-contract.mjs';

/**
 * MCP business input field -> facade parameter, per action. THE table: `mapApprovedInputToFacade`
 * is written in terms of it, so there is no second copy to drift.
 */
export const MCP_TO_FACADE = Object.freeze({
  comment: Object.freeze({ tid: 'postId', target_uin: 'target', content: 'content' }),
  like: Object.freeze({ tid: 'postId', target_uin: 'target' }),
});

/**
 * Actions the AUTHORIZER can approve but the WRITE PATH cannot execute without losing approved
 * business data. Declared (not merely implied by a missing branch) so a caller can read the gap by
 * name instead of discovering it as an unexplained refusal.
 */
export const UNSUPPORTED_WRITE_ACTIONS = Object.freeze({
  publish: 'facade has no ugc_right / target_uins field: visibility and named recipients would be dropped',
  reply: 'facade has no comment_uin / reply_uin / reply_name field: the parent comment author would be dropped',
});

/** Optional MCP fields with no facade counterpart. Presence is a refusal, never a drop. */
const UNMAPPABLE_FIELDS = Object.freeze({ like: Object.freeze(['abstime']) });

/** Every refusal this module emits. Fixed strings: nothing caller-derived is echoed back. */
export const WRITE_AUTHORIZATION_REFUSAL = Object.freeze({
  INVALID_REQUEST: 'invalid-request',   // the writeOp frame itself is unusable
  INVALID_INPUT: 'invalid-input',       // the business input violates the MCP contract
  UNMAPPABLE_ACTION: 'unmappable-action', // action unknown here, or one of the two declared gaps
  UNMAPPABLE_FIELD: 'unmappable-field', // a declared gap in a supported action (like+abstime)
  NOT_APPROVED: 'not-approved',         // prepare() returned null: host said no, or said nothing
  NOT_VERIFIED: 'not-verified',         // the ticket no longer matches the expected operation
  CLAIM_REFUSED: 'claim-refused',       // B2 refused the durable claim (replay / store state)
});

/** The exact frame `writeOp` reads. Extra keys are refused rather than ignored. */
const REQUEST_KEYS = Object.freeze(['id', 'action', 'input', 'consumption', 'connectionEpoch', 'source']);
/** Same 128-character bound every other id in this subsystem uses. */
const MAX_ID = 128;

const refusal = (reason, extra) => Object.freeze({
  ok: false,
  stage: 'authorize',
  reason,
  transportCalled: false,
  ...extra,
});

const isPlainObject = (value) => {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Canonical decimal string for a QQ identity the MCP contract already accepted.
 *
 * Both legal spellings of one account collapse to ONE string here. `null` means "cannot be
 * canonicalised", which callers report as `invalid-input` — this never guesses.
 */
function canonicalQq(value) {
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) {
    const asNumber = Number(value);
    if (Number.isSafeInteger(asNumber) && String(asNumber) === value) return value;
  }
  return null;
}

/**
 * Map an APPROVED business input onto facade parameters — or refuse.
 *
 * Pure: no I/O, no clock, no store, no host. Safe to call BEFORE `prepare()`, so an operation that
 * could never be executed honestly is refused without bothering the host or taking a claim.
 *
 * @param {string} action  an MCP write action name
 * @param {object} input   the MCP business input (`qzone-mcp-contract.mjs`)
 * @returns {{ok:true, operation:object} | {ok:false, reason:string, detail?:string}}
 */
export function mapApprovedInputToFacade(action, input) {
  // ── 1. is this an action this composition can execute at all? ─────────────────────────────
  if (typeof action !== 'string' || !Object.hasOwn(MCP_TO_FACADE, action)) {
    // An action the write path does not accept, or one of the two it cannot execute without
    // losing approved fields. One refusal word — "this cannot be mapped" — plus the named gap.
    return Object.freeze({
      ok: false,
      reason: WRITE_AUTHORIZATION_REFUSAL.UNMAPPABLE_ACTION,
      ...(Object.hasOwn(UNSUPPORTED_WRITE_ACTIONS, action) ? { detail: UNSUPPORTED_WRITE_ACTIONS[action] } : {}),
    });
  }
  if (!isPlainObject(input)) {
    return Object.freeze({ ok: false, reason: WRITE_AUTHORIZATION_REFUSAL.INVALID_INPUT });
  }

  // ── 2. no field may be silently ignored ──────────────────────────────────────────────────
  // The allowlist comes from the WRITE CONTRACT itself (`allowedFieldsFor`), so a field the builder
  // would reject is refused here too and there is no second spelling of the rule.
  const declared = allowedFieldsFor(action);
  if (!Array.isArray(declared)) {
    return Object.freeze({ ok: false, reason: WRITE_AUTHORIZATION_REFUSAL.UNMAPPABLE_ACTION });
  }
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || !declared.includes(key)) {
      return Object.freeze({ ok: false, reason: WRITE_AUTHORIZATION_REFUSAL.INVALID_INPUT });
    }
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
      // An accessor would execute caller code while "reading" the approved operation.
      return Object.freeze({ ok: false, reason: WRITE_AUTHORIZATION_REFUSAL.INVALID_INPUT });
    }
    if (Array.isArray(UNMAPPABLE_FIELDS[action]) && UNMAPPABLE_FIELDS[action].includes(key)) {
      return Object.freeze({ ok: false, reason: WRITE_AUTHORIZATION_REFUSAL.UNMAPPABLE_FIELD, detail: key });
    }
  }

  // ── 3. the MCP contract's own validation (required fields, value shapes, exclusivity) ────
  if (!validateQzoneMcpInput(action, input)) {
    return Object.freeze({ ok: false, reason: WRITE_AUTHORIZATION_REFUSAL.INVALID_INPUT });
  }

  // ── 4. build the facade parameters from the ONE table ────────────────────────────────────
  const table = MCP_TO_FACADE[action];
  const target = canonicalQq(input.target_uin);
  if (target === null) {
    return Object.freeze({ ok: false, reason: WRITE_AUTHORIZATION_REFUSAL.INVALID_INPUT });
  }
  // A plain frozen object; every key comes from the static table above, so the construction
  // cannot be steered by caller-supplied key names.
  const operation = {};
  for (const [mcpField, facadeField] of Object.entries(table)) {
    if (mcpField === 'target_uin') { operation[facadeField] = target; continue; }
    if (!Object.hasOwn(input, mcpField)) continue; // `like` carries no body
    operation[facadeField] = input[mcpField];
  }
  return Object.freeze({ ok: true, operation: Object.freeze(operation) });
}

/** Canonical text of a mapping, for the "approved == to-be-sent" comparison. */
const operationText = (operation) => JSON.stringify([
  operation.postId ?? null,
  operation.target ?? null,
  operation.content ?? null,
]);

/** Read a `writeOp` frame: exact keys, own data properties, plain object. */
function readRequest(value) {
  try {
    if (!isPlainObject(value)) return null;
    const out = {};
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || !REQUEST_KEYS.includes(key)) return null;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) return null;
      out[key] = descriptor.value;
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Build the composed write authorizer.
 *
 * @param {object} options
 * @param {{prepare:Function, verify:Function, claim:Function, finish:Function}} options.authorizer
 *   the B3 operation authorizer (`createQzoneOperationAuthorizer`). Any object exposing those four
 *   functions is accepted — a delegating wrapper is a supported shape — but a missing function is
 *   refused at CONSTRUCTION time, so a half-wired handle cannot reach the send.
 * @param {{write:Function}} options.writePath the reviewed offline write path instance. A factory is
 *   NOT needed here: the approval check happens BEFORE `write()` and the sent operation is taken
 *   from the approved snapshot, so nothing has to be spliced into the transport.
 * @returns {Readonly<{writeOp: Function}>}
 */
export function createQzoneWriteAuthorizer({ authorizer, writePath } = {}) {
  for (const name of ['prepare', 'verify', 'claim', 'finish']) {
    if (!authorizer || typeof authorizer[name] !== 'function') {
      throw new TypeError(`write authorizer needs an authorizer object with a ${name}() function`);
    }
  }
  if (!writePath || typeof writePath.write !== 'function') {
    throw new TypeError('write authorizer needs a writePath with a write() function');
  }

  /**
   * Execute ONE host-approved write, at most once.
   *
   * @param {object} request
   * @param {string} request.id               facade id (quota / replay key; NOT covered by approval)
   * @param {string} request.action           MCP write action name
   * @param {object} request.input            MCP business input — the thing the host approves
   * @param {object} request.consumption      branded origin-ledger consumption
   * @param {number} request.connectionEpoch  live connection epoch
   * @param {string} [request.source]         facade provenance (`qq` / `patrol`); audit only
   * @returns {Promise<object>} always `{ok, stage, transportCalled}`. The write path's own result
   *   fields are passed through UNRENAMED; a successful call also carries `approved:true`.
   */
  async function writeOp(request) {
    // ── step 0a: the frame itself ──────────────────────────────────────────────────────────
    const frame = readRequest(request);
    if (frame === null) return refusal(WRITE_AUTHORIZATION_REFUSAL.INVALID_REQUEST);
    const { id, action, input, consumption, connectionEpoch } = frame;
    const source = frame.source;

    if (typeof id !== 'string' || !id || id.length > MAX_ID) {
      return refusal(WRITE_AUTHORIZATION_REFUSAL.INVALID_REQUEST);
    }
    if (source !== undefined && source !== null && typeof source !== 'string') {
      return refusal(WRITE_AUTHORIZATION_REFUSAL.INVALID_REQUEST);
    }

    // ── step 0b: MAP first, so an unmappable operation never reaches the host ─────────────
    // One branch covers both "unknown action" and the two declared gaps; the detail names the gap.
    // Refusing here costs nothing: no approval request, no ticket, no claim, no quota.
    const planned = mapApprovedInputToFacade(action, input);
    if (planned.ok !== true) {
      return refusal(planned.reason, planned.detail === undefined ? {} : { detail: planned.detail });
    }

    // ── step 1: ASK THE HOST ──────────────────────────────────────────────────────────────
    // `prepare` takes its identity from the branded consumption and digests the FROZEN input, so
    // "what the host sees" and "what this call is about" are the same bytes. `null` is a refusal:
    // no retry, no second ask, and no ticket to finish.
    const ticket = await authorizer.prepare({ action, input, consumption, connectionEpoch });
    if (!ticket) return refusal(WRITE_AUTHORIZATION_REFUSAL.NOT_APPROVED);

    try {
      const expected = { action, input, consumption, connectionEpoch };

      // ── step 2: is this still the approved operation? ───────────────────────────────────
      if (authorizer.verify(ticket, expected) !== true) {
        return refusal(WRITE_AUTHORIZATION_REFUSAL.NOT_VERIFIED);
      }

      // ── step 3: the ONE durable claim ────────────────────────────────────────────────
      // A second claim of the same ticket is idempotent `{ok:true}` inside the authorizer, but this
      // module calls it exactly once per write, so one logical write == one claim attempt. A
      // throwing store PROPAGATES (deliberately): a broken transaction must never be mistaken for
      // an allow, and nothing is remembered as claimed.
      const claimOutcome = authorizer.claim(ticket, expected);
      if (!claimOutcome || claimOutcome.ok !== true) {
        return refusal(WRITE_AUTHORIZATION_REFUSAL.CLAIM_REFUSED, {
          claimReason: typeof claimOutcome?.reason === 'string' ? claimOutcome.reason : 'unknown',
        });
      }

      // ── step 3b: bind the SENT operation to the APPROVED one ──────────────────────────
      // The approved snapshot lives in the ticket (`operation.input`, deep-frozen, derived from the
      // canonical text that was digested). Re-mapping FROM THAT SNAPSHOT — instead of from the
      // caller's live object — is what makes "approved == sent" true even if the caller mutates its
      // object between `prepare` and here. The comparison below is a belt on top of that: it must
      // never fail, and if it ever does, nothing is sent.
      const approved = mapApprovedInputToFacade(ticket.operation?.action ?? action, ticket.operation?.input);
      if (approved.ok !== true || operationText(approved.operation) !== operationText(planned.operation)) {
        return refusal(WRITE_AUTHORIZATION_REFUSAL.NOT_VERIFIED);
      }

      // ── step 4: the reviewed write path, exactly once, unchanged ──────────────────────
      // No gate, no reservation and no final check is repeated here: `write()` owns all three, on
      // the state committed at that moment. Its result is returned with its OWN fields — the stage
      // names ('reserve' / 'authorize' / 'transport') are inputs to downstream mapping
      // (`mapWriteResult`), so rewriting them here would silently change audit semantics.
      const result = await writePath.write({
        id,
        action,
        ...approved.operation,
        ...(typeof source === 'string' ? { source } : {}),
      });
      return Object.freeze({ ...result, approved: true });
    } finally {
      // Retire the ticket in EVERY branch — refusal, exception and success. `finish` does NOT delete
      // the durable B2 claim, and this module never asks it to: a claim taken is evidence that the
      // call may have run, and neither a refusal nor a throw proves otherwise.
      authorizer.finish(ticket);
    }
  }

  return Object.freeze({ writeOp });
}
