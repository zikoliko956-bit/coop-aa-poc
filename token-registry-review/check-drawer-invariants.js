const fs = require('fs')
const assert = require('assert')

const file = process.argv[2]
assert(file, 'Pass path to upstream token-registry.oscript')
const src = fs.readFileSync(file, 'utf8')

function has(re, message) {
  assert(re.test(src), message)
}

// A withdrawal key must be derived from the transaction sender, not a caller-supplied address.
has(/\$drawer_key\s*=\s*trigger\.address\s*\|\|\s*'_'/,
  'withdrawal drawer key is not bound to trigger.address')

// A withdrawal must be bounded by the sender-owned drawer balance.
has(/if\s*\(var\[\$drawer_key\]\s*<\s*trigger\.data\.amount\)/,
  'withdrawal amount is not checked against the sender drawer balance')

// Timed drawers must remain unavailable until their expiry timestamp.
has(/timestamp\s*<\s*\$expiry_ts/,
  'drawer expiry check missing')

// The payment output for withdrawal must go to the transaction sender.
has(/address:\s*"\{trigger\.address\}"/,
  'withdrawal payment destination is not trigger.address')

// Public move must be expiry-gated and only move accounting between drawer keys.
// It must not issue a payment itself.
const moveStart = src.indexOf('// move money from a warmed-up drawer to drawer 0')
assert(moveStart >= 0, 'public move handler not found')
const moveEnd = src.indexOf('// deposit money in favor of a symbol-asset link', moveStart)
assert(moveEnd > moveStart, 'could not isolate move handler')
const move = src.slice(moveStart, moveEnd)
assert(/trigger\.data\.address/.test(move), 'move handler no longer targets explicit drawer owner')
assert(/timestamp\s*<\s*\$expiry_ts/.test(move), 'move handler lacks expiry gate')
assert(/var\[\$drawer_key\]\s*=\s*false/.test(move), 'move handler does not clear source drawer')
assert(/var\[\$drawer_0_key\]\s*\+=\s*\$balance/.test(move), 'move handler does not credit drawer 0')
assert(!/app:\s*'payment'/.test(move), 'public move unexpectedly emits a payment')

console.log('PASS: withdrawal is sender-bound, amount-limited, and expiry-gated')
console.log('PASS: public move only reclassifies expired drawer balance; it does not pay the caller')
console.log('REVIEW RESULT: no unauthorized drawer withdrawal primitive demonstrated by these paths')
