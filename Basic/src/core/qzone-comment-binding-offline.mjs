import { allowOfflineComments } from './qzone-read-boundary-offline.mjs';
import { canReadNewOwnComment } from './qzone-policy-offline.mjs';

const ERROR = 'invalid authorized qzone reply binding';
const ID = /^[A-Za-z0-9_-]{1,128}$/;

function invalid() { throw new TypeError(ERROR); }

function record(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid();
  return value;
}

function field(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !Object.hasOwn(descriptor, 'value')) invalid();
  return descriptor.value;
}

function optionalField(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return undefined;
  if (!Object.hasOwn(descriptor, 'value')) invalid();
  return descriptor.value;
}

function text(value, pattern = null) {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value, 'utf8') > 1024 * 1024 || (pattern && !pattern.test(value))) invalid();
  return value;
}

function qq(value) {
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || String(number) !== value) invalid();
    return String(number);
  }
  if (!Number.isSafeInteger(value) || value <= 0) invalid();
  return String(value);
}

function list(value, max = 100) {
  if (!Array.isArray(value) || value.length > max) invalid();
  const result = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) invalid();
    result.push(descriptor.value);
  }
  return result;
}

function snapshotAuthorization(targetInput, metadataInput, scopeInput) {
  const sourceTarget = record(targetInput);
  const sourceMetadata = record(metadataInput);
  const sourceScope = record(scopeInput);
  const target = { author: qq(field(sourceTarget, 'author')), id: text(field(sourceTarget, 'id'), ID) };
  const metadata = {
    author: qq(field(sourceMetadata, 'author')),
    id: text(field(sourceMetadata, 'id'), ID),
    time: field(sourceMetadata, 'time'),
  };
  // ⚠️ `admin` IS NO LONGER READ (t47). A scope that still carries `admin: true` is accepted but
  // buys nothing: `allowOfflineComments` -> `canReadPost` no longer honours it, so only `friend`
  // (with the seven-day window) and `sharedPostId` (one explicitly shared post) can authorize.
  // Capturing the field and then ignoring it would be worse than not capturing it: a caller would
  // see it validated and assume it still meant something.
  const scope = {
    author: qq(field(sourceScope, 'author')),
    friend: field(sourceScope, 'friend'),
    sharedPostId: optionalField(sourceScope, 'sharedPostId'),
    now: field(sourceScope, 'now'),
  };
  if (typeof scope.friend !== 'boolean' ||
      (scope.sharedPostId !== undefined && typeof scope.sharedPostId !== 'string') ||
      !Number.isFinite(scope.now) || !Number.isFinite(metadata.time) ||
      !allowOfflineComments(target, metadata, scope)) invalid();
  return { target, metadata, scope };
}

function bind(target, detail, parentIdInput, replyIdInput) {
  const parentId = text(parentIdInput, ID);
  const replyId = text(replyIdInput, ID);
  const envelope = record(detail);
  if (field(envelope, 'status') !== 'ok' || field(envelope, 'retcode') !== 0) invalid();
  const data = record(field(envelope, 'data'));
  const postId = text(field(data, 'tid'), ID);
  if (postId !== target.id) invalid();

  const comments = list(field(data, 'comments'));
  const parents = [];
  for (const rawParent of comments) {
    const parent = record(rawParent);
    if (field(parent, 'comment_id') === parentId) parents.push(parent);
  }
  if (parents.length !== 1) invalid();

  const parent = parents[0];
  const parentCommentId = text(field(parent, 'comment_id'), ID);
  const parentQq = qq(field(parent, 'uin'));
  text(field(parent, 'name'));
  const replies = list(field(parent, 'replies'));
  const matches = [];
  for (const rawReply of replies) {
    const reply = record(rawReply);
    if (field(reply, 'comment_id') === replyId) matches.push(reply);
  }
  if (matches.length !== 1) invalid();

  const reply = matches[0];
  const replyCommentId = text(field(reply, 'comment_id'), ID);
  const replyQq = qq(field(reply, 'uin'));
  const replyName = text(field(reply, 'name'));
  if (text(field(reply, 'parent_comment_id'), ID) !== parentCommentId ||
      qq(field(reply, 'parent_comment_uin')) !== parentQq) invalid();

  return Object.freeze({
    targetQq: target.author,
    postId,
    parentCommentId,
    parentQq,
    replyCommentId,
    replyQq,
    replyName,
  });
}


/**
 * Binds ONE comment out of a plain `get_qzone_msg_detail` page, for a reply.
 *
 * WHY THIS EXISTS: `own-new-comment` needs `scope.event` — a host-attested "this comment is new,
 * for this account, on this post". OneBot pushes no QZone comment events, so in production that
 * event has no source and `state.commentEvidence` stayed empty; every reply was refused
 * `missing_comment_evidence`. This binding supplies evidence from the OTHER read that already
 * works: the plain comment page.
 *
 * WHAT IT PROVES, AND WHAT IT DOES NOT:
 *   · the post is the one the caller asked for (`tid` must match `target.id`)
 *   · the comment EXISTS in the platform response, exactly once (a duplicate id is ambiguous and
 *     refused rather than guessed)
 *   · its author and display name come from the platform bytes, never from the caller
 * It does NOT prove the comment is NEW, and it is weaker than the `own-new-comment` path on
 * purpose. The threat model here is "the MODEL invents a comment"; a model has no way to name a
 * comment id the platform did not just return. What this cannot stop is in-process code forging a
 * projection — that limitation is shared with `bindAuthorizedQzoneReply` and is stated in the
 * evidence store's header, not papered over.
 *
 * `commentName` is read from the platform row. `filterOfflineCommentPage` deliberately drops it
 * (a display label is not an identity that layer can vouch for), so the name has to come from
 * `detail` here — the same bytes the id came from.
 */
export function bindAuthorizedPlainComment(targetInput, detailInput, commentIdInput) {
  try {
    const sourceTarget = record(targetInput);
    const target = {
      author: qq(field(sourceTarget, 'author')),
      id: text(field(sourceTarget, 'id'), ID),
    };
    // The SELECTOR is normalised exactly like a platform id, because the platform is free to send
    // `12345` where the model wrote `"12345"` and refusing that would report "this comment does not
    // exist" for a comment that does.
    const selectedCommentId = normalizedCommentId(commentIdInput);
    const envelope = record(detailInput);
    if (field(envelope, 'status') !== 'ok' || field(envelope, 'retcode') !== 0) invalid();
    const data = record(field(envelope, 'data'));
    // `tid` stays STRING-ONLY on purpose: the projection layer already refuses a numeric `tid`
    // (`requiredString`), so accepting one here would widen a contract that was never numeric.
    if (text(field(data, 'tid'), ID) !== target.id) invalid();
    const comments = list(field(data, 'comments'));
    const matches = [];
    let nestedMatch = false;
    for (const rawParent of comments) {
      const parent = record(rawParent);
      if (normalizedCommentId(field(parent, 'comment_id')) === selectedCommentId) matches.push(parent);
      // ── SECOND-LEVEL REPLIES ARE WALKED, NOT SELECTED ──────────────────────────────────────
      // The row this binding produces is COMMENT-shaped (`replyUin: null`), i.e. "reply to the
      // person who wrote this comment". A second-level reply already HAS a parent comment, so
      // addressing it needs `parentCommentId`/`parentQq`/`replyCommentId` — the
      // `bindAuthorizedQzoneReply` shape. Rather than emit a comment-shaped row for a nested id
      // (which would let a reply address the wrong person), the walk below only DETECTS it: a
      // nested id that matches makes the answer ambiguous and the binding refuses.
      //
      // It must still be walked: a nested id silently treated as "not found" would turn a
      // misaddressed request into a plain `missing` answer with no hint that the id existed.
      const replies = list(field(parent, 'replies'));
      for (const rawReply of replies) {
        const reply = record(rawReply);
        // Numeric nested ids are still refused below: a second-level reply cannot produce a
        // comment-shaped row at all, so normalising it here would only hide that fact.
        if (normalizedCommentId(field(reply, 'comment_id')) === selectedCommentId) nestedMatch = true;
      }
    }
    // Exactly one: two rows for one id means the identity is ambiguous, and picking one would be a
    // guess about WHO the reply is addressed to. `123` and `"123"` are the SAME id here, so a page
    // carrying both forms counts as a duplicate rather than as two candidates.
    if (nestedMatch || matches.length !== 1) invalid();
    const comment = matches[0];
    return Object.freeze({
      targetQq: target.author,
      postId: target.id,
      commentId: normalizedCommentId(field(comment, 'comment_id')),
      commentQq: qq(field(comment, 'uin')),
      commentName: text(field(comment, 'name')),
    });
  } catch {
    throw new TypeError(ERROR);
  }
}

/**
 * Normalise one comment id the way the PROJECTION layer already does, and only that way.
 *
 * `projectQzoneOnebotCommentProjection` accepts a non-negative safe integer OR a string matching
 * `ID`, and canonicalises the number to its decimal string (`:36-41`). A binding that compared raw
 * values would therefore disagree with the page it was handed: the projection says `"12345"`, the
 * platform said `12345`, and `===` says they differ.
 *
 * Deliberately NOT `String(value)`: that would turn `1.5`, `-1`, `NaN`, `true` and `{}` into ids.
 * Anything the projection would refuse is refused here too, which is what keeps the two layers
 * from drifting apart again.
 */
function normalizedCommentId(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) invalid();
    value = String(value);
  }
  return text(value, ID);
}

function snapshotOwnNewEvent(targetInput, eventInput, selectedCommentIdInput) {
  const sourceTarget = record(targetInput);
  const sourceEvent = record(eventInput);
  const target = {
    author: qq(field(sourceTarget, 'author')),
    id: text(field(sourceTarget, 'id'), ID),
  };
  const selectedCommentId = text(selectedCommentIdInput, ID);
  const event = {
    isNew: field(sourceEvent, 'isNew'),
    selfId: qq(field(sourceEvent, 'selfId')),
    author: qq(field(sourceEvent, 'author')),
    postId: text(field(sourceEvent, 'postId'), ID),
    commentId: text(field(sourceEvent, 'commentId'), ID),
  };
  if (!canReadNewOwnComment(event, {
    author: target.author,
    postId: target.id,
    commentId: selectedCommentId,
  })) invalid();
  return { target, event, selectedCommentId };
}

function detailData(target, detail) {
  const envelope = record(detail);
  if (field(envelope, 'status') !== 'ok' || field(envelope, 'retcode') !== 0) invalid();
  const data = record(field(envelope, 'data'));
  if (text(field(data, 'tid'), ID) !== target.id) invalid();
  return data;
}

function validateUniqueEventCommentPage(data) {
  if (typeof field(data, 'content') !== 'string') invalid();
  const commentCount = field(data, 'comment_num');
  if (!Number.isSafeInteger(commentCount) || commentCount < 0) invalid();
  const comments = list(field(data, 'comments'));
  const ids = new Set();
  let total = 0;
  const register = (id) => {
    if (ids.has(id)) invalid();
    ids.add(id);
    total += 1;
    if (total > 100) invalid();
  };
  const validateFields = (comment) => {
    const id = text(field(comment, 'comment_id'), ID);
    const uin = qq(field(comment, 'uin'));
    if (typeof field(comment, 'name') !== 'string' ||
        !Number.isSafeInteger(field(comment, 'time')) || field(comment, 'time') < 0 ||
        typeof field(comment, 'content') !== 'string') invalid();
    return { id, uin };
  };

  for (const rawParent of comments) {
    const parent = record(rawParent);
    const parentIdentity = validateFields(parent);
    register(parentIdentity.id);
    const replies = list(field(parent, 'replies'));
    for (const rawReply of replies) {
      const reply = record(rawReply);
      const replyIdentity = validateFields(reply);
      register(replyIdentity.id);
      if (text(field(reply, 'parent_comment_id'), ID) !== parentIdentity.id ||
          qq(field(reply, 'parent_comment_uin')) !== parentIdentity.uin) invalid();
    }
  }
}

// Binds one already-authorized reply from a SnowLuma detail response. The
// caller must supply trusted target, post metadata and scope; this pure helper
// cannot authorize a fetch or prove where those context values came from.
// It returns identity fields for the selected reply only, never page content.
export function bindAuthorizedQzoneReply(target, metadata, scope, detail, parentCommentId, replyCommentId) {
  try {
    const authorization = snapshotAuthorization(target, metadata, scope);
    return bind(authorization.target, detail, parentCommentId, replyCommentId);
  } catch {
    throw new TypeError(ERROR);
  }
}

// Exception for a trusted, authenticated new-comment event on the bot's own
// older post. The event is the authorization evidence and must be verified by
// the caller as platform-originated. This identity binding does not authorize
// a write or permit returning/logging other comments from the detail page.
export function bindAuthorizedOwnNewQzoneComment(target, event, detail, commentId) {
  try {
    const authorization = snapshotOwnNewEvent(target, event, commentId);
    const data = detailData(authorization.target, detail);
    validateUniqueEventCommentPage(data);
    const comments = list(field(data, 'comments'));
    const matches = [];
    for (const rawComment of comments) {
      const comment = record(rawComment);
      if (field(comment, 'comment_id') === authorization.selectedCommentId) matches.push(comment);
    }
    if (matches.length !== 1) invalid();
    const comment = matches[0];
    return Object.freeze({
      targetQq: authorization.target.author,
      postId: authorization.target.id,
      commentId: text(field(comment, 'comment_id'), ID),
      commentQq: qq(field(comment, 'uin')),
      commentName: text(field(comment, 'name')),
    });
  } catch {
    throw new TypeError(ERROR);
  }
}

// Same trusted event prerequisite for a new second-level reply on the bot's
// own older post. The event comment ID must equal the selected reply ID; the
// reply must also match the selected parent in the detail payload. This is not
// a write authorization and returns no page or unrelated comment data.
export function bindAuthorizedOwnNewQzoneReply(target, event, detail, parentCommentId, replyCommentId) {
  try {
    const authorization = snapshotOwnNewEvent(target, event, replyCommentId);
    validateUniqueEventCommentPage(detailData(authorization.target, detail));
    return bind(authorization.target, detail, parentCommentId, authorization.selectedCommentId);
  } catch {
    throw new TypeError(ERROR);
  }
}
