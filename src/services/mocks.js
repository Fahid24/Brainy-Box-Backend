// Realistic mock data for dev mode. Deterministic via seeded RNG so charts
// look the same across reloads. Generates 6 months of orders + consignments.

let seed = 42;
const rand = () => {
  seed = (seed * 9301 + 49297) % 233280;
  return seed / 233280;
};
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const reset = (n = 42) => (seed = n);

const PRODUCT_CATALOG = [
  { name: 'BrainyBox Logic Puzzle Cube', cat: 'Toys' },
  { name: 'Memory Match Cards (Deluxe)', cat: 'Toys' },
  { name: 'STEM Robotics Kit Jr.', cat: 'STEM' },
  { name: 'Wooden Tangram Set', cat: 'Toys' },
  { name: 'Math Genius Workbook Vol. 1', cat: 'Books' },
  { name: 'Word Wizard Flashcards', cat: 'Books' },
  { name: 'Chess Master Travel Set', cat: 'Games' },
  { name: 'Sudoku Champion Notebook', cat: 'Books' },
  { name: 'Coding for Kids Starter Kit', cat: 'STEM' },
  { name: 'Galaxy Constellation Globe', cat: 'Science' },
  { name: 'Microscope Explorer Set', cat: 'Science' },
  { name: 'Brain Teaser Booster Pack', cat: 'Games' },
];

const ORDER_STATUSES = ['completed', 'processing', 'on-hold', 'cancelled', 'pending'];
const STATUS_WEIGHT = [0.62, 0.22, 0.05, 0.06, 0.05];

const PATHAO_STATUSES = [
  'Delivered',
  'In_Review',
  'Pickup',
  'In_Transit',
  'At_Sorting_Hub',
  'Returned',
  'Cancelled',
];
const PATHAO_WEIGHT = [0.7, 0.05, 0.06, 0.1, 0.04, 0.03, 0.02];

function weightedPick(items, weights) {
  const r = rand();
  let acc = 0;
  for (let i = 0; i < items.length; i++) {
    acc += weights[i];
    if (r <= acc) return items[i];
  }
  return items[items.length - 1];
}

function generateProducts() {
  reset(7);
  return PRODUCT_CATALOG.map((p, i) => {
    const price = between(450, 4500);
    const cost = Math.round(price * (0.45 + rand() * 0.25));
    const stock = rand() < 0.3 ? between(0, 4) : between(8, 80);
    return {
      id: 1000 + i,
      name: p.name,
      sku: `BB-${String(1000 + i).padStart(4, '0')}`,
      price: String(price),
      regular_price: String(price),
      sale_price: '',
      stock_quantity: stock,
      manage_stock: true,
      stock_status: stock > 0 ? 'instock' : 'outofstock',
      categories: [{ id: i, name: p.cat, slug: p.cat.toLowerCase() }],
      images: [
        {
          id: i,
          src: `https://picsum.photos/seed/bb${i}/200/200`,
          alt: p.name,
        },
      ],
      meta_data: [{ key: '_wc_cog_cost', value: String(cost) }],
      date_created: new Date(Date.now() - between(30, 365) * 86400000).toISOString(),
    };
  });
}

function generateOrders(products) {
  reset(13);
  const now = Date.now();
  const sixMonthsMs = 180 * 86400000;
  const orders = [];
  const totalOrders = 142;

  for (let i = 0; i < totalOrders; i++) {
    const id = 5000 + i;
    const created = new Date(now - rand() * sixMonthsMs);
    const lineCount = between(1, 4);
    const line_items = [];
    let total = 0;

    for (let j = 0; j < lineCount; j++) {
      const product = pick(products);
      const qty = between(1, 3);
      const unitPrice = parseFloat(product.price);
      total += unitPrice * qty;
      line_items.push({
        id: id * 10 + j,
        name: product.name,
        product_id: product.id,
        quantity: qty,
        price: unitPrice,
        total: String(unitPrice * qty),
      });
    }

    const status = weightedPick(ORDER_STATUSES, STATUS_WEIGHT);
    orders.push({
      id,
      number: String(id),
      status,
      currency: 'BDT',
      total: total.toFixed(2),
      date_created: created.toISOString(),
      date_created_gmt: created.toISOString(),
      billing: {
        first_name: pick(['Tahmid', 'Ayesha', 'Rakib', 'Nusrat', 'Omar', 'Sadia', 'Imran', 'Rumana']),
        last_name: pick(['Rahman', 'Hossain', 'Khan', 'Akter', 'Ahmed', 'Chowdhury', 'Islam']),
        city: pick(['Dhaka', 'Chittagong', 'Sylhet', 'Khulna', 'Rajshahi']),
        phone: `01${between(3, 9)}${between(10000000, 99999999)}`,
      },
      line_items,
    });
  }

  return orders.sort(
    (a, b) => new Date(b.date_created) - new Date(a.date_created),
  );
}

function generateConsignments(orders) {
  reset(29);
  const consignments = [];
  for (const o of orders) {
    if (rand() > 0.78) continue; // ~78% of orders have a Pathao shipment
    const status = weightedPick(PATHAO_STATUSES, PATHAO_WEIGHT);
    consignments.push({
      consignment_id: `DA${String(900000 + o.id).padStart(8, '0')}`,
      merchant_order_id: String(o.id),
      order_status: status,
      delivery_fee: between(60, 180),
      created_at: o.date_created,
      recipient_name: `${o.billing.first_name} ${o.billing.last_name}`,
      recipient_phone: o.billing.phone,
      recipient_city: o.billing.city,
    });
  }
  return consignments;
}

let cachedProducts = null;
let cachedOrders = null;
let cachedConsignments = null;

function ensure() {
  if (!cachedProducts) {
    cachedProducts = generateProducts();
    cachedOrders = generateOrders(cachedProducts);
    cachedConsignments = generateConsignments(cachedOrders);
  }
}

export const mock = {
  products() {
    ensure();
    return cachedProducts;
  },
  product(id) {
    ensure();
    return cachedProducts.find((p) => String(p.id) === String(id));
  },
  updateProduct(id, payload) {
    ensure();
    const p = cachedProducts.find((x) => String(x.id) === String(id));
    if (!p) throw new Error('Product not found');
    Object.assign(p, payload);
    if (payload.stock_quantity != null) p.stock_quantity = +payload.stock_quantity;
    if (payload.regular_price) p.price = String(payload.regular_price);
    return p;
  },
  orders({ startDate, endDate, status } = {}) {
    ensure();
    let list = cachedOrders;
    if (startDate) list = list.filter((o) => o.date_created >= startDate);
    if (endDate) list = list.filter((o) => o.date_created <= endDate + 'T23:59:59Z');
    if (status) list = list.filter((o) => o.status === status);
    return list;
  },
  consignments({ startDate, endDate } = {}) {
    ensure();
    let list = cachedConsignments;
    if (startDate) list = list.filter((c) => c.created_at >= startDate);
    if (endDate) list = list.filter((c) => c.created_at <= endDate + 'T23:59:59Z');
    return list;
  },
};
