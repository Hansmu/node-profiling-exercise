// SCENARIO: CPU hot path (algorithmic complexity)
//
// Symptom:  high CPU, throughput collapses as input grows, latency scales with data size.
// Tool:     CPU profile (--cpu-prof / DevTools) -> one fat "self time" function in the flame graph.
//
// The bad version finds customers with more than one order using nested
// array scans: O(n^2). The fixed version uses a Map: O(n).

const ORDER_COUNT = 6000;

function makeOrders(n) {
  const orders = [];
  for (let i = 0; i < n; i++) {
    // ~1/3 of customers order more than once
    const customer = `customer-${Math.floor(Math.random() * n * 0.66)}@example.com`;
    orders.push({ id: i, customer, total: Math.round(Math.random() * 10000) / 100 });
  }
  return orders;
}

// BAD: for every order, scan the whole list again (filter) and then scan the
// result list again (some). Shows up as a wide, flat bar in the flame graph.
function findRepeatCustomersSlow(orders) {
  const repeat = [];
  for (const order of orders) {
    const count = orders.filter((o) => o.customer === order.customer).length;
    if (count > 1 && !repeat.some((c) => c === order.customer)) {
      repeat.push(order.customer);
    }
  }
  return repeat;
}

// FIXED: one pass to count, one pass to collect.
function findRepeatCustomersFast(orders) {
  const counts = new Map();
  for (const order of orders) {
    counts.set(order.customer, (counts.get(order.customer) ?? 0) + 1);
  }
  const repeat = [];
  for (const [customer, count] of counts) if (count > 1) repeat.push(customer);
  return repeat;
}

const orders = makeOrders(ORDER_COUNT);

export default {
  name: 'cpu-hotpath',
  bad: () => ({ repeatCustomers: findRepeatCustomersSlow(orders).length }),
  fixed: () => ({ repeatCustomers: findRepeatCustomersFast(orders).length }),
};
