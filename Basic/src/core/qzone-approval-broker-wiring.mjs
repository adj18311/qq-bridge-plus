// Independent synchronous approval broker composition; no runtime dependencies.
import { createQzoneOperationApprovalBroker } from './qzone-operation-approval-console.mjs';
import { createQzoneWriteAudit } from './qzone-write-audit-offline.mjs';
import { createQzoneApprovalAuditRecorder } from './qzone-write-audit-broker-adapter-offline.mjs';

const APPROVAL_KEYS = Object.freeze(['store', 'clock', 'capacity']);

function readClosedOptions(value, allowed, message) {
  const copy = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) throw new TypeError(message);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new TypeError(message);
    copy[key] = descriptor.value;
  }
  return copy;
}

/**
 * Build the approval broker AND the sink its decisions are recorded in.
 *
 * The three modules are wired exactly the way their own headers describe — sink -> recorder -> broker
 * — so the `approval` row lands in `state.writeAudit` before the ticket is released. Nothing here
 * creates a second audit trail: the returned `audit` is the same sink the write path must be given
 * (through `writeWiring.audit` or the runtime assembly's `audit` option) for the three rows of one
 * authorisation to share an `authorizationId`.
 *
 * @param {object} options
 * @param {{read: Function, update: Function}} options.store  the offline store; its `state.writeAudit`
 *   array is the sink. The handle is used verbatim — no wrapper is minted here.
 * @param {() => number} options.clock  trusted clock, integer milliseconds. Used for `decidedAt`.
 * @param {number} [options.capacity]  pending-ticket cap, 1..1024 (the broker's own default is 64).
 * @returns a frozen `{ broker, audit, recordDecision }`.
 * @throws {TypeError} on any missing, mistyped or unknown dependency. No default is invented.
 */
export function createQzoneProductionApprovalBroker(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('invalid production approval broker options');
  }
  const supplied = readClosedOptions(options, APPROVAL_KEYS, 'invalid production approval broker options');
  const { store } = supplied;
  if (!store || typeof store.read !== 'function' || typeof store.update !== 'function') {
    throw new TypeError('production approval broker needs a store with read/update');
  }
  if (typeof supplied.clock !== 'function') {
    throw new TypeError('production approval broker needs a clock function');
  }
  const { clock } = supplied;
  let capacity;
  // An EXPLICIT `undefined` is the caller omitting it, exactly as the runtime treats an absent
  // option elsewhere in this repository. Any other non-integer is refused rather than coerced.
  if (supplied.capacity !== undefined) {
    capacity = supplied.capacity;
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 1024) {
      throw new TypeError('invalid production approval broker capacity');
    }
  }
  const audit = createQzoneWriteAudit({ store });
  const recorder = createQzoneApprovalAuditRecorder({ audit, clock });
  const recordDecision = createQzoneStrictDecisionRecorder(recorder);
  const broker = createQzoneOperationApprovalBroker(
    capacity === undefined ? { clock, recordDecision } : { clock, capacity, recordDecision },
  );
  return Object.freeze({ broker, audit, recordDecision });
}

/**
 * Normalise a decision recorder's answer to a SYNCHRONOUS boolean.
 *
 * WHY NOT PASS THE RECORDER THROUGH DIRECTLY: the broker accepts strict `true` only and closes the
 * ticket otherwise, but it must also stay possible to read the outcome of `decide()` as one value.
 * If a recorder ever answered a thenable, `decide()` would be `false` while the promise settled
 * `true` in the background — the approval would exist in one place and not in the other. This
 * wrapper removes that ambiguity structurally: `true` stays `true`; `false`, a throw, `null`,
 * `1`, `'true'`, `undefined` and every thenable become `false`.
 *
 * An observed thenable is given no-op handlers so a rejection cannot escape as an unhandled
 * rejection after the ticket has already been closed.
 *
 * @param {(decision: object) => unknown} recorder  the raw recorder (e.g.
 *   `createQzoneApprovalAuditRecorder`'s product).
 * @returns `(decision) => boolean`.
 */
export function createQzoneStrictDecisionRecorder(recorder) {
  if (typeof recorder !== 'function') throw new TypeError('strict decision recorder needs a function');
  return function recordDecision(decision) {
    let recorded;
    try {
      recorded = recorder(decision);
    } catch {
      return false;
    }
    if (recorded === true) return true;
    if (recorded !== false) {
      try {
        const then = recorded !== null && (typeof recorded === 'object' || typeof recorded === 'function')
          ? recorded.then
          : undefined;
        if (typeof then === 'function') then.call(recorded, () => {}, () => {});
      } catch { /* an unruly thenable is still just a non-approval */ }
    }
    return false;
  };
}

