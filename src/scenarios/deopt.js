// SCENARIO: V8 deoptimization / megamorphic code
//
// Symptom:  a small, innocent-looking function is unexpectedly hot. No
//           algorithmic problem, just "slow for no reason".
// Tool:     --trace-deopt (prints "bailout"/"deoptimizing" with a reason),
//           CPU profile (DevTools may flag "Not optimized" / deopt reasons),
//           comparing against a monomorphic version.
//
// V8 optimizes property access by assuming objects share a "hidden class"
// (shape). Objects with different property sets / ORDER have different
// shapes. 1 shape = monomorphic (fast), 2-4 = polymorphic, 5+ = megamorphic
// (slow generic lookup). Changing value types (number -> string) causes
// optimized code to be thrown away (deopt).

const COUNT = 200_000;
const ROUNDS = 10;

// BAD: same logical "rectangle", built in many different ways. The first
// part of the data is uniform (so V8 optimizes `area` for ONE shape), then the
// odd ones arrive - exactly like production traffic after warm-up - and the
// optimized code has to be thrown away ("wrong map" deopts).
function makeShapesInconsistent() {
  const shapes = [];
  for (let i = 0; i < COUNT; i++) {
    const kind = i < COUNT / 4 ? 0 : i % 7;
    switch (kind) {
      case 0: shapes.push({ w: i % 10, h: 2 }); break;
      case 1: shapes.push({ h: 2, w: i % 10 }); break;               // different order
      case 2: shapes.push({ w: i % 10, h: 2, color: 'red' }); break;  // extra prop
      case 3: shapes.push({ id: i, w: i % 10, h: 2 }); break;
      case 4: { const s = {}; s.h = 2; s.w = i % 10; shapes.push(s); break; }
      case 5: shapes.push({ w: i % 10, h: 2, z: 0, label: 'x' }); break;
      case 6: shapes.push({ w: String(i % 10), h: 2 }); break;        // w is a string!
    }
  }
  return shapes;
}

// GOOD: one class, one shape, always numbers.
class Rect {
  constructor(w, h) {
    this.w = w;
    this.h = h;
  }
}
function makeShapesConsistent() {
  const shapes = [];
  for (let i = 0; i < COUNT; i++) shapes.push(new Rect(i % 10, 2));
  return shapes;
}

// The hot function. Identical code for both variants - only the data differs.
function area(shape) {
  return shape.w * shape.h;
}

function totalArea(shapes) {
  let total = 0;
  for (let r = 0; r < ROUNDS; r++) {
    for (let i = 0; i < shapes.length; i++) total += area(shapes[i]);
  }
  return total;
}

const inconsistent = makeShapesInconsistent();
const consistent = makeShapesConsistent();

export default {
  name: 'deopt',
  bad: () => ({ total: totalArea(inconsistent) }),
  fixed: () => ({ total: totalArea(consistent) }),
};
