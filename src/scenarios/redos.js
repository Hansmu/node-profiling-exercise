// SCENARIO: Catastrophic regex backtracking (ReDoS)
//
// Symptom:  one specific input makes a request take seconds while the
//           event loop is frozen. Normal inputs are fine, so it's
//           intermittent and data-dependent.
// Tool:     CPU profile -> time attributed to a "RegExp: ..." node or to the
//           function calling .test(); event loop delay spikes.

// BAD: nested quantifiers (\w+\s?)* - for a string that almost matches,
// the engine tries exponentially many ways to split it.
const SLOW_NAME = /^(\w+\s?)*$/;

// FIXED: unambiguous - each character can only be matched one way.
const FAST_NAME = /^\w+(?:\s\w+)*$/;

// 26 word chars followed by a char that makes the match fail.
// Each extra character roughly doubles the time of the bad regex.
const EVIL_INPUT = 'a'.repeat(26) + '!';

function validateDisplayNameSlow(name) {
  return SLOW_NAME.test(name);
}

function validateDisplayNameFast(name) {
  return FAST_NAME.test(name);
}

export default {
  name: 'redos',
  bad: () => ({ valid: validateDisplayNameSlow(EVIL_INPUT) }),
  fixed: () => ({ valid: validateDisplayNameFast(EVIL_INPUT) }),
};
