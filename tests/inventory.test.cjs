const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'inventory.js'), 'utf8') + '\nthis.Inventory = Inventory;', context);
const { Inventory } = context;

test('legacy stock migrates without inventing a tracked bag', () => {
  const med = { stock: 7, threshold: 3 };
  assert.equal(Inventory.total(med, 'home'), 7);
  assert.equal(Inventory.total(med, 'bag'), null);
  assert.equal(Inventory.low(med, 'home'), false);
  assert.equal(Inventory.total({}, 'home'), null);
});

test('home debit opens only the necessary packages and transfer credits bag', () => {
  const med = { inventory: { home: { packages: 2, unitsPerPackage: 10, open: 3, threshold: 5 }, bag: { quantity: 2, threshold: 1 } } };
  const taken = Inventory.debit(med, 'home', 5);
  assert.equal(taken.amount, 5);
  assert.equal(med.inventory.home.packages, 1);
  assert.equal(med.inventory.home.open, 8);
  assert.equal(Inventory.credit(med, 'bag', taken.amount), true);
  assert.equal(Inventory.total(med, 'bag'), 7);
});

test('shortfall debits only available quantity and credit preserves later changes', () => {
  const med = { inventory: { home: { packages: 0, unitsPerPackage: 10, open: 0, threshold: 5 }, bag: { quantity: 2, threshold: 1 } } };
  const taken = Inventory.debit(med, 'bag', 3);
  assert.equal(taken.shortfall, 1);
  med.inventory.bag.quantity = 4;
  Inventory.credit(med, 'bag', taken.amount);
  assert.equal(Inventory.total(med, 'bag'), 6);
});

test('decimal quantities do not open an extra package', () => {
  const med = { inventory: { home: { packages: 5, unitsPerPackage: 0.1, open: 0.3, threshold: 0 }, bag: { quantity: null, threshold: 0 } } };
  Inventory.debit(med, 'home', 0.6);
  assert.equal(med.inventory.home.packages, 2);
  assert.equal(med.inventory.home.open, 0);
});
