import assert from 'node:assert/strict';
import { add } from '../src/math.mjs';
import { message } from '../src/message.mjs';

assert.equal(add(2, 3), 5);
assert.equal(message, 'hello');
console.log('ALL_PASS');
