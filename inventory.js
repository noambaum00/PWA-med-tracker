const Inventory = (() => {
  const round = number => Math.round((number + Number.EPSILON) * 1000) / 1000;
  const nonnegative = value => Math.max(0, Number(value) || 0);

  function ensure(medicine) {
    if (!medicine.inventory || typeof medicine.inventory !== 'object') {
      const tracked = medicine.stock !== null && medicine.stock !== undefined && medicine.stock !== '';
      medicine.inventory = {
        home: { packages: 0, unitsPerPackage: 0, open: tracked ? nonnegative(medicine.stock) : null, threshold: nonnegative(medicine.threshold ?? 5) },
        bag: { quantity: null, threshold: 5 }
      };
    }
    return medicine.inventory;
  }

  function total(medicine, source) {
    const inventory = ensure(medicine);
    if (source === 'bag') return inventory.bag.quantity == null ? null : nonnegative(inventory.bag.quantity);
    const home = inventory.home;
    return home.open == null ? null : round(nonnegative(home.open) + nonnegative(home.packages) * nonnegative(home.unitsPerPackage));
  }

  function low(medicine, source) {
    const quantity = total(medicine, source);
    const section = ensure(medicine)[source];
    return quantity !== null && quantity <= nonnegative(section.threshold);
  }

  function debit(medicine, source, requested) {
    const inventory = ensure(medicine);
    const available = total(medicine, source);
    if (available === null) return { amount: 0, tracked: false, shortfall: 0 };
    const amount = round(Math.min(available, nonnegative(requested)));
    if (source === 'bag') inventory.bag.quantity = round(available - amount);
    else {
      const home = inventory.home;
      const open = nonnegative(home.open);
      const size = nonnegative(home.unitsPerPackage);
      const packages = nonnegative(home.packages);
      const opened = open < amount && size > 0 ? Math.min(packages, Math.ceil((Math.round(amount * 1000) - Math.round(open * 1000)) / Math.round(size * 1000))) : 0;
      home.packages = packages - opened;
      home.open = round(open + opened * size - amount);
    }
    return { amount, tracked: true, shortfall: round(nonnegative(requested) - amount) };
  }

  function credit(medicine, source, amount) {
    const inventory = ensure(medicine);
    if (total(medicine, source) === null) return false;
    if (source === 'bag') inventory.bag.quantity = round(nonnegative(inventory.bag.quantity) + amount);
    else inventory.home.open = round(nonnegative(inventory.home.open) + amount);
    return true;
  }

  return { ensure, total, low, debit, credit, round };
})();
